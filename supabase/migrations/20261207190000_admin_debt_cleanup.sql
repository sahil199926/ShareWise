-- Admin-only netting of explicitly selected open debts. Preview and replacement
-- share the same server-side plan; client-supplied amounts are never accepted.
begin;

create or replace function public.plan_debt_cleanup(p_debts jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  balances jsonb;
  remaining jsonb;
  transfers jsonb := '[]'::jsonb;
  payer record;
  receiver record;
  payment numeric;
begin
  -- Integer paise throughout: no floating point or cumulative rounding drift.
  with entries as (
    select * from jsonb_to_recordset(p_debts) as d(
      debtor_id uuid, creditor_id uuid, debtor_name text, creditor_name text,
      debtor_email text, creditor_email text, amount numeric
    )
  ), movements as (
    select debtor_id as id, debtor_name as name, debtor_email as email,
      -round(amount * 100) as paise from entries
    union all
    select creditor_id, creditor_name, creditor_email, round(amount * 100)
    from entries
  ), net as (
    select id, max(name) as name, max(email) as email, sum(paise) as paise
    from movements group by id
  )
  select jsonb_agg(jsonb_build_object(
    'personId', id, 'name', name, 'email', email, 'netAmount', paise / 100,
    'paise', paise
  ) order by id) into balances from net;

  remaining := balances;
  loop
    -- Prefer exact opposing balances, then settle the largest outstanding pair.
    select a.value as item into payer
    from jsonb_array_elements(remaining) a
    where (a.value ->> 'paise')::numeric < 0
    order by exists (
      select 1 from jsonb_array_elements(remaining) b
      where (b.value ->> 'paise')::numeric = -(a.value ->> 'paise')::numeric
    ) desc, (a.value ->> 'paise')::numeric, a.value ->> 'personId'
    limit 1;
    exit when not found;

    select b.value as item into receiver
    from jsonb_array_elements(remaining) b
    where (b.value ->> 'paise')::numeric > 0
    order by ((b.value ->> 'paise')::numeric = -(payer.item ->> 'paise')::numeric) desc,
      (b.value ->> 'paise')::numeric desc, b.value ->> 'personId'
    limit 1;
    if not found then raise exception 'Debt balances do not add up'; end if;

    payment := least(-(payer.item ->> 'paise')::numeric, (receiver.item ->> 'paise')::numeric);
    transfers := transfers || jsonb_build_array(jsonb_build_object(
      'debtorId', payer.item ->> 'personId', 'debtorName', payer.item ->> 'name',
      'creditorId', receiver.item ->> 'personId', 'creditorName', receiver.item ->> 'name',
      'amount', payment / 100
    ));
    select jsonb_agg(case
      when item ->> 'personId' = payer.item ->> 'personId'
        then jsonb_set(item, '{paise}', to_jsonb((item ->> 'paise')::numeric + payment))
      when item ->> 'personId' = receiver.item ->> 'personId'
        then jsonb_set(item, '{paise}', to_jsonb((item ->> 'paise')::numeric - payment))
      else item end order by item ->> 'personId')
    into remaining from jsonb_array_elements(remaining) item;
  end loop;

  return jsonb_build_object('balances', balances, 'suggestions', transfers);
end;
$$;

create or replace function public.preview_group_debt_cleanup(p_group_id uuid, p_ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  sources jsonb;
  plan jsonb;
  old_total numeric;
  new_total numeric;
  old_count integer;
  new_count integer;
begin
  perform public.assert_group_member(p_group_id, array['owner', 'admin']);
  if p_ids is null or cardinality(p_ids) < 2 or cardinality(p_ids) > 100
    or cardinality(p_ids) <> (select count(distinct id) from unnest(p_ids) id)
  then raise exception 'Select between 2 and 100 different open debts'; end if;

  select jsonb_agg(to_jsonb(d) || jsonb_build_object(
    'debtor_name', coalesce(dm.display_name, debtor.name), 'debtor_email', debtor.email,
    'creditor_name', coalesce(cm.display_name, creditor.name), 'creditor_email', creditor.email
  ) order by d.id), sum(d.amount), count(*)
  into sources, old_total, old_count
  from public.debts d
  join public.app_users debtor on debtor.id = d.debtor_id
  join public.app_users creditor on creditor.id = d.creditor_id
  join public.group_members dm on dm.group_id = d.group_id and dm.user_id = d.debtor_id
  join public.group_members cm on cm.group_id = d.group_id and cm.user_id = d.creditor_id
  where d.group_id = p_group_id and d.id = any(p_ids) and d.status = 'open'
    and d.created_at >= public.group_subscription_history_start(p_group_id)
    and dm.status in ('active', 'invited') and dm.archived_at is null
    and cm.status in ('active', 'invited') and cm.archived_at is null;
  if old_count <> cardinality(p_ids) then
    raise exception 'Some selected debts changed or are no longer available. Refresh and select them again.';
  end if;
  if exists (select 1 from jsonb_array_elements(sources) d
    where d ->> 'amount' in ('NaN', 'Infinity', '-Infinity')
      or (d ->> 'amount')::numeric <= 0 or (d ->> 'amount')::numeric <> round((d ->> 'amount')::numeric, 2)
      or d ->> 'debtor_id' = d ->> 'creditor_id')
  then raise exception 'Selected debts contain an invalid amount or person'; end if;

  plan := public.plan_debt_cleanup(sources);
  new_count := jsonb_array_length(plan -> 'suggestions');
  select coalesce(sum((s ->> 'amount')::numeric), 0) into new_total
  from jsonb_array_elements(plan -> 'suggestions') s;

  return plan || jsonb_build_object(
    'sources', sources, 'originalCount', old_count, 'suggestedCount', new_count,
    'originalTotal', old_total, 'suggestedTotal', new_total,
    'canApply', new_count <= old_count and (new_count < old_count or new_total < old_total),
    'token', md5('debt-cleanup-v1:' || p_group_id::text || sources::text || plan::text)
  );
end;
$$;

create or replace function public.apply_group_debt_cleanup(p_group_id uuid, p_ids uuid[], p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  plan jsonb;
  actor public.app_users;
  cleanup_id uuid := gen_random_uuid();
  suggestion jsonb;
  next_id uuid;
  created_ids jsonb := '[]'::jsonb;
  removed_count integer;
begin
  perform public.assert_group_member(p_group_id, array['owner', 'admin']);
  if p_ids is null or cardinality(p_ids) < 2 or cardinality(p_ids) > 100 then
    raise exception 'Select between 2 and 100 different open debts';
  end if;
  -- Consistent lock order prevents simultaneous cleanup operations from
  -- consuming the same originals, and excludes concurrent edits/close requests.
  perform id from public.debts
  where group_id = p_group_id and id = any(p_ids) order by id for update;

  plan := public.preview_group_debt_cleanup(p_group_id, p_ids);
  if p_token is null or p_token <> plan ->> 'token' then
    raise exception 'Selected debts changed since the preview. Review a fresh preview before accepting.';
  end if;
  if not (plan ->> 'canApply')::boolean then
    raise exception 'These debts cannot be reduced further. Nothing was changed.';
  end if;
  select * into actor from public.app_users where id = public.current_app_user_id();

  for suggestion in select value from jsonb_array_elements(plan -> 'suggestions')
  loop
    perform public.assert_debt_people_in_group(
      p_group_id, (suggestion ->> 'debtorId')::uuid, (suggestion ->> 'creditorId')::uuid
    );
    -- Replacing existing obligations is settlement, not new spending. It does
    -- not consume monthly creation capacity or bypass the caller's access check.
    insert into public.debts (
      group_id, debtor_id, creditor_id, amount, note, expense_date, batch_id,
      status, created_by_email, created_by_name
    ) values (
      p_group_id, (suggestion ->> 'debtorId')::uuid, (suggestion ->> 'creditorId')::uuid,
      (suggestion ->> 'amount')::numeric,
      format('Debt cleanup %s: replaces %s selected debts. Original details retained in the audit history.',
        left(cleanup_id::text, 8), cardinality(p_ids)),
      null, cleanup_id, 'open', actor.email, actor.name
    ) returning id into next_id;
    created_ids := created_ids || jsonb_build_array(next_id);
  end loop;

  delete from public.debts where group_id = p_group_id and id = any(p_ids);
  get diagnostics removed_count = row_count;
  if removed_count <> cardinality(p_ids) then raise exception 'Selected debts changed. Nothing was saved.'; end if;

  perform public.record_audit_event(p_group_id, 'debts.simplified', 'debt_cleanup', cleanup_id::text,
    jsonb_build_object('originals', plan -> 'sources', 'suggestions', plan -> 'suggestions',
      'balances', plan -> 'balances', 'createdIds', created_ids));
  return jsonb_build_object('cleanupId', cleanup_id, 'removedCount', removed_count,
    'createdCount', jsonb_array_length(created_ids));
end;
$$;

revoke all on function public.plan_debt_cleanup(jsonb) from public, anon, authenticated;
revoke all on function public.preview_group_debt_cleanup(uuid, uuid[]) from public, anon, authenticated;
revoke all on function public.apply_group_debt_cleanup(uuid, uuid[], text) from public, anon, authenticated;
-- Firebase tokens have no Supabase role claim and reach PostgREST as anon.
-- Both RPCs still require a verified Google identity and owner/admin membership.
grant execute on function public.preview_group_debt_cleanup(uuid, uuid[]) to anon, authenticated;
grant execute on function public.apply_group_debt_cleanup(uuid, uuid[], text) to anon, authenticated;

commit;
