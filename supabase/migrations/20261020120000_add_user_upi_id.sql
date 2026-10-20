begin;

alter table public.app_users
  add column if not exists upi_id text;

alter table public.app_users
  drop constraint if exists app_users_upi_id_format;
alter table public.app_users
  add constraint app_users_upi_id_format check (
    upi_id is null
    or upi_id ~ '^[a-z0-9][a-z0-9._-]{1,255}@[a-z0-9][a-z0-9.-]{1,63}$'
  );

create or replace function public.get_my_context()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  person public.app_users;
  firebase_subject text;
  normalized_email text;
  display_name text;
  picture text;
begin
  if not public.is_trusted_firebase_user() then
    raise exception 'Only a verified Google account can use Karja Tracker';
  end if;

  firebase_subject := auth.jwt() ->> 'sub';
  normalized_email := lower(trim(auth.jwt() ->> 'email'));
  display_name := coalesce(nullif(trim(auth.jwt() ->> 'name'), ''), split_part(normalized_email, '@', 1));
  picture := nullif(trim(coalesce(auth.jwt() ->> 'picture', '')), '');

  select * into person from public.app_users where firebase_uid = firebase_subject limit 1;
  if person.id is null then
    if exists (
      select 1 from public.app_users
      where email = normalized_email and firebase_uid is not null and firebase_uid <> firebase_subject
    ) then
      raise exception 'This email is already connected to another account';
    end if;

    update public.app_users
    set firebase_uid = firebase_subject,
        name = coalesce(nullif(name, ''), display_name),
        avatar_url = case when picture ~ '^https://' then picture else avatar_url end,
        archived_at = null
    where email = normalized_email and firebase_uid is null
    returning * into person;
  end if;

  if person.id is null then
    insert into public.app_users (name, email, password_hash, type, avatar_url, firebase_uid)
    values (
      display_name, normalized_email, null, 'User',
      case when picture ~ '^https://' then picture else null end,
      firebase_subject
    ) returning * into person;
  else
    update public.app_users
    set name = coalesce(nullif(name, ''), display_name),
        avatar_url = case when picture ~ '^https://' then picture else avatar_url end,
        archived_at = null
    where id = person.id returning * into person;
  end if;

  update public.group_members
  set status = 'active', joined_at = coalesce(joined_at, now()), archived_at = null
  where user_id = person.id and status = 'invited';

  return jsonb_build_object(
    'user', jsonb_build_object(
      'id', person.id, 'name', person.name, 'email', person.email,
      'age', person.age, 'score', person.score, 'upiId', person.upi_id,
      'avatarUrl', person.avatar_url,
      'subscription', public.subscription_entitlements(person.id)
    ),
    'groups', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', team.id,
          'name', team.name,
          'role', membership.role,
          'sheetSyncEnabled', team.sheet_sync_enabled,
          'memberLimit', (group_context.value -> 'subscription' ->> 'maxMembersPerGroup')::integer,
          'subscriptionOwner', group_context.value -> 'subscriptionOwner',
          'subscription', group_context.value -> 'subscription',
          'canCreateDebt', (group_context.value ->> 'canCreateDebt')::boolean,
          'freezeReason', group_context.value ->> 'freezeReason'
        ) order by team.created_at, team.name
      )
      from public.group_members membership
      join public.groups team on team.id = membership.group_id
      cross join lateral (
        select public.group_subscription_context(team.id) as value
      ) group_context
      where membership.user_id = person.id
        and membership.status = 'active'
        and membership.archived_at is null
        and team.archived_at is null
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.get_my_profile()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  person public.app_users;
begin
  select * into person from public.app_users where id = public.current_app_user_id();
  if person.id is null then raise exception 'Profile not found'; end if;
  return jsonb_build_object(
    'id', person.id,
    'name', person.name,
    'email', person.email,
    'age', person.age,
    'score', person.score,
    'upiId', person.upi_id,
    'avatarUrl', person.avatar_url
  );
end;
$$;

drop function if exists public.update_my_profile(text, integer);
create function public.update_my_profile(
  p_name text,
  p_age integer,
  p_upi_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  person public.app_users;
  normalized_upi_id text := lower(trim(coalesce(p_upi_id, '')));
begin
  if trim(coalesce(p_name, '')) = '' then raise exception 'Name is required'; end if;
  if normalized_upi_id <> ''
    and normalized_upi_id !~ '^[a-z0-9][a-z0-9._-]{1,255}@[a-z0-9][a-z0-9.-]{1,63}$'
  then
    raise exception 'Enter a valid UPI ID, such as name@bank';
  end if;

  update public.app_users
  set name = trim(p_name),
      age = p_age,
      upi_id = nullif(normalized_upi_id, '')
  where id = public.current_app_user_id()
  returning * into person;
  if person.id is null then raise exception 'Profile not found'; end if;

  return jsonb_build_object(
    'id', person.id,
    'name', person.name,
    'email', person.email,
    'age', person.age,
    'score', person.score,
    'upiId', person.upi_id,
    'avatarUrl', person.avatar_url
  );
end;
$$;

create or replace function public.list_group_users(
  p_group_id uuid,
  p_page integer default 1,
  p_page_size integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  page_num integer := greatest(coalesce(p_page, 1), 1);
  page_size integer := least(greatest(coalesce(p_page_size, 20), 1), 20);
  total_count integer;
  page_count integer;
  rows jsonb;
begin
  perform public.assert_group_member(p_group_id, array['owner', 'admin']);
  select count(*) into total_count from public.group_members
  where group_id = p_group_id and status <> 'archived';
  page_count := greatest(ceil(total_count::numeric / page_size), 1);

  select coalesce(jsonb_agg(item order by ord), '[]'::jsonb) into rows
  from (
    select jsonb_build_object(
      'id', person.id,
      'membershipId', membership.id,
      'name', coalesce(membership.display_name, person.name),
      'email', person.email,
      'type', case when membership.role in ('owner', 'admin') then 'SUPER ADMIN' else 'User' end,
      'role', membership.role,
      'status', membership.status,
      'age', membership.age,
      'score', membership.score,
      'upiId', person.upi_id,
      'avatarUrl', person.avatar_url,
      'subscription', public.subscription_entitlements(person.id)
    ) as item,
    coalesce(membership.display_name, person.name) as ord
    from public.group_members membership
    join public.app_users person on person.id = membership.user_id
    where membership.group_id = p_group_id and membership.status <> 'archived'
    order by coalesce(membership.display_name, person.name)
    limit page_size offset (page_num - 1) * page_size
  ) listed;

  return jsonb_build_object(
    'users', rows,
    'pagination', jsonb_build_object(
      'page', page_num, 'pageSize', page_size,
      'total', total_count, 'totalPages', page_count
    )
  );
end;
$$;

drop function if exists public.create_group_user(uuid, text, text, text);
create function public.create_group_user(
  p_group_id uuid,
  p_name text,
  p_email text,
  p_role text default 'member',
  p_upi_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := public.current_app_user_id();
  member_user uuid;
  normalized_email text := lower(trim(coalesce(p_email, '')));
  normalized_upi_id text := lower(trim(coalesce(p_upi_id, '')));
  next_role text := case when p_role = 'admin' then 'admin' else 'member' end;
  is_active boolean;
  group_context jsonb;
  stored_upi_id text;
begin
  perform public.assert_group_member(p_group_id, array['owner', 'admin']);
  group_context := public.group_subscription_context(p_group_id);
  if (group_context ->> 'memberCount')::integer >=
      (group_context -> 'subscription' ->> 'maxMembersPerGroup')::integer then
    raise exception 'This group has reached its subscription limit of % people.',
      group_context -> 'subscription' ->> 'maxMembersPerGroup';
  end if;
  if trim(coalesce(p_name, '')) = '' or normalized_email = '' then
    raise exception 'Name and email are required';
  end if;
  if normalized_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Enter a valid email';
  end if;
  if normalized_upi_id <> ''
    and normalized_upi_id !~ '^[a-z0-9][a-z0-9._-]{1,255}@[a-z0-9][a-z0-9.-]{1,63}$'
  then
    raise exception 'Enter a valid UPI ID, such as name@bank';
  end if;

  insert into public.app_users as existing (name, email, password_hash, type, upi_id)
  values (trim(p_name), normalized_email, null, 'User', nullif(normalized_upi_id, ''))
  on conflict (email) do update
  set upi_id = coalesce(existing.upi_id, excluded.upi_id);

  select id, (firebase_uid is not null or auth_user_id is not null), upi_id
  into member_user, is_active, stored_upi_id
  from public.app_users where email = normalized_email;

  insert into public.group_members (
    group_id, user_id, role, status, invited_by_user_id, joined_at, display_name
  ) values (
    p_group_id, member_user, next_role,
    case when is_active then 'active' else 'invited' end,
    actor, case when is_active then now() else null end, trim(p_name)
  )
  on conflict (group_id, user_id) do update
  set role = excluded.role, status = excluded.status,
      display_name = excluded.display_name, archived_at = null;

  if next_role = 'admin' then
    update public.groups set subscription_owner_user_id = member_user
    where id = p_group_id;
    perform public.sync_subscription_owner_usage(member_user);
  end if;

  perform public.record_audit_event(
    p_group_id, 'member.added', 'user', member_user::text,
    jsonb_build_object(
      'email', normalized_email,
      'role', next_role,
      'subscriptionControlTransferred', next_role = 'admin'
    )
  );

  return jsonb_build_object(
    'id', member_user, 'name', trim(p_name), 'email', normalized_email,
    'upiId', stored_upi_id,
    'type', case when next_role = 'admin' then 'SUPER ADMIN' else 'User' end,
    'role', next_role,
    'subscription', public.subscription_entitlements(member_user)
  );
end;
$$;

drop function if exists public.update_group_user(uuid, uuid, text, integer, numeric, text);
create function public.update_group_user(
  p_group_id uuid,
  p_user_id uuid,
  p_name text,
  p_age integer,
  p_score numeric,
  p_role text default 'member',
  p_upi_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := public.current_app_user_id();
  found public.app_users;
  current_role text;
  current_controller uuid;
  next_role text := case when p_role = 'admin' then 'admin' else 'member' end;
  normalized_upi_id text := lower(trim(coalesce(p_upi_id, '')));
begin
  perform public.assert_group_member(p_group_id, array['owner', 'admin']);
  select role into current_role
  from public.group_members
  where group_id = p_group_id and user_id = p_user_id and status <> 'archived';
  if current_role is null then raise exception 'Person not found in this group'; end if;
  if current_role = 'owner' then next_role := 'owner'; end if;
  if trim(coalesce(p_name, '')) = '' then raise exception 'Name is required'; end if;
  if normalized_upi_id <> ''
    and normalized_upi_id !~ '^[a-z0-9][a-z0-9._-]{1,255}@[a-z0-9][a-z0-9.-]{1,63}$'
  then
    raise exception 'Enter a valid UPI ID, such as name@bank';
  end if;

  select subscription_owner_user_id into current_controller
  from public.groups where id = p_group_id;

  update public.group_members
  set role = next_role, display_name = trim(p_name), age = p_age, score = p_score
  where group_id = p_group_id and user_id = p_user_id;

  if next_role = 'admin' and current_role not in ('owner', 'admin') then
    update public.groups set subscription_owner_user_id = p_user_id where id = p_group_id;
    perform public.sync_subscription_owner_usage(p_user_id);
  elsif current_controller = p_user_id and next_role = 'member' then
    update public.groups set subscription_owner_user_id = actor where id = p_group_id;
    perform public.sync_subscription_owner_usage(actor);
  end if;

  update public.app_users
  set upi_id = nullif(normalized_upi_id, '')
  where id = p_user_id
  returning * into found;

  perform public.record_audit_event(
    p_group_id, 'member.updated', 'user', p_user_id::text,
    jsonb_build_object(
      'role', next_role,
      'subscriptionControlTransferred', next_role = 'admin' and current_role not in ('owner', 'admin')
    )
  );

  return jsonb_build_object(
    'id', found.id,
    'name', trim(p_name),
    'email', found.email,
    'type', case when next_role in ('owner', 'admin') then 'SUPER ADMIN' else 'User' end,
    'role', next_role,
    'age', p_age,
    'score', p_score,
    'upiId', found.upi_id,
    'avatarUrl', found.avatar_url,
    'subscription', public.subscription_entitlements(found.id)
  );
end;
$$;

revoke all on function public.update_my_profile(text, integer, text) from public, anon, authenticated;
revoke all on function public.create_group_user(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.update_group_user(uuid, uuid, text, integer, numeric, text, text) from public, anon, authenticated;

grant execute on function public.get_my_context() to anon, authenticated;
grant execute on function public.get_my_profile() to anon, authenticated;
grant execute on function public.update_my_profile(text, integer, text) to anon, authenticated;
grant execute on function public.list_group_users(uuid, integer, integer) to anon, authenticated;
grant execute on function public.create_group_user(uuid, text, text, text, text) to anon, authenticated;
grant execute on function public.update_group_user(uuid, uuid, text, integer, numeric, text, text) to anon, authenticated;

commit;
