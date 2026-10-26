begin;

-- Pro groups can contain 30 people, including the subscription owner.
update public.subscription_plans
set max_members_per_group = 30,
    updated_at = now()
where id = 'pro';

-- Keep the stored capacity of existing Pro groups in sync as well.
update public.groups team
set member_limit = 30
from public.app_users owner
join public.user_subscriptions subscription
  on subscription.id = owner.active_subscription_id
where team.subscription_owner_user_id = owner.id
  and subscription.plan_id = 'pro'
  and team.member_limit < 30;

-- A group's effective cap follows its controller's current plan. This also
-- lets existing groups gain capacity when their controller upgrades to Pro.
create or replace function public.enforce_group_member_limit()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  controller uuid;
  allowed integer;
  current_count integer;
begin
  if new.status = 'archived' then return new; end if;

  perform pg_advisory_xact_lock(hashtext(new.group_id::text));

  select subscription_owner_user_id into controller
  from public.groups
  where id = new.group_id and archived_at is null;

  if controller is null then
    raise exception 'Group not found';
  end if;

  allowed := (public.subscription_entitlements(controller) ->> 'maxMembersPerGroup')::integer;

  select count(*) into current_count
  from public.group_members
  where group_id = new.group_id
    and status <> 'archived'
    and archived_at is null
    and (tg_op = 'INSERT' or id <> new.id);

  if current_count >= allowed then
    raise exception 'This group supports up to % members. Contact contact@eonlint.com for a higher limit.', allowed;
  end if;

  return new;
end;
$$;

commit;
