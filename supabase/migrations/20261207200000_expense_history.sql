-- Preserve the original expense independently of its mutable settlement debts.
begin;

create table public.expense_history (
  id uuid not null,
  group_id uuid not null references public.groups(id) on delete cascade,
  note text not null,
  expense_date date,
  total_amount numeric(14,2),
  split_method text check (split_method in ('equal', 'percentage', 'amount')),
  participants jsonb not null default '[]',
  transfers jsonb not null default '[]',
  created_by_name text not null,
  created_at timestamptz not null default now(),
  source text not null check (source in ('expense', 'legacy')),
  primary key (group_id, id)
);
create index expense_history_group_created_idx
  on public.expense_history(group_id, created_at desc, id);
alter table public.expense_history enable row level security;
revoke all on public.expense_history from public, anon, authenticated;

-- Old records contain transfers, not the original bill. Recover the available
-- transfers, including originals preserved by the debt-cleanup audit trail.
with originals as (
  select to_jsonb(d) as item, 0 as priority from public.debts d
  union all
  select item || jsonb_build_object('group_id', a.group_id), 1
  from public.audit_events a
  cross join lateral jsonb_array_elements(a.metadata -> 'originals') item
  where a.event_type = 'debts.simplified'
), distinct_originals as (
  select distinct on (item ->> 'group_id', item ->> 'id') item
  from originals order by item ->> 'group_id', item ->> 'id', priority
), enriched as (
  select (item ->> 'batch_id')::uuid as batch_id,
    (item ->> 'group_id')::uuid as group_id, item,
    coalesce(item ->> 'debtor_name', dm.display_name, debtor.name, 'Former member') as debtor_name,
    coalesce(item ->> 'creditor_name', cm.display_name, creditor.name, 'Former member') as creditor_name
  from distinct_originals
  left join public.app_users debtor on debtor.id = (item ->> 'debtor_id')::uuid
  left join public.app_users creditor on creditor.id = (item ->> 'creditor_id')::uuid
  left join public.group_members dm
    on dm.group_id = (item ->> 'group_id')::uuid and dm.user_id = debtor.id
  left join public.group_members cm
    on cm.group_id = (item ->> 'group_id')::uuid and cm.user_id = creditor.id
  where item ->> 'batch_id' is not null and item ->> 'expense_date' is not null
)
insert into public.expense_history
  (id, group_id, note, expense_date, transfers, created_by_name, created_at, source)
select batch_id, group_id, max(item ->> 'note'), min((item ->> 'expense_date')::date),
  jsonb_agg(jsonb_build_object(
    'id', item ->> 'id', 'debtorId', item ->> 'debtor_id', 'debtorName', debtor_name,
    'creditorId', item ->> 'creditor_id', 'creditorName', creditor_name,
    'amount', (item ->> 'amount')::numeric
  ) order by item ->> 'id'),
  coalesce(max(item ->> 'created_by_name'), 'Former member'),
  min((item ->> 'created_at')::timestamptz), 'legacy'
from enriched group by batch_id, group_id;

-- Continue retaining imports and expenses created by older app versions. Never
-- infer a bill total or individual shares from a net transfer.
create function public.retain_legacy_expense_history()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  transfer jsonb;
begin
  if new.batch_id is null or new.expense_date is null then return new; end if;
  select jsonb_build_object(
    'id', new.id, 'debtorId', new.debtor_id,
    'debtorName', coalesce(dm.display_name, d.name),
    'creditorId', new.creditor_id, 'creditorName', coalesce(cm.display_name, c.name),
    'amount', new.amount
  ) into transfer
  from public.app_users d cross join public.app_users c
  left join public.group_members dm on dm.group_id = new.group_id and dm.user_id = d.id
  left join public.group_members cm on cm.group_id = new.group_id and cm.user_id = c.id
  where d.id = new.debtor_id and c.id = new.creditor_id;

  insert into public.expense_history
    (id, group_id, note, expense_date, transfers, created_by_name, created_at, source)
  values (new.batch_id, new.group_id, new.note, new.expense_date,
    jsonb_build_array(transfer), new.created_by_name, new.created_at, 'legacy')
  on conflict (group_id, id) do update
    set transfers = public.expense_history.transfers || excluded.transfers
    where public.expense_history.source = 'legacy';
  return new;
end;
$$;
create trigger retain_expense_history after insert on public.debts
  for each row execute function public.retain_legacy_expense_history();

create function public.create_group_expense(
  p_group_id uuid, p_note text, p_expense_date date, p_total_amount numeric,
  p_split_method text, p_participants jsonb
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  batch uuid := gen_random_uuid();
  actor public.app_users;
  participants jsonb;
  balances numeric[];
  people uuid[];
  payer integer;
  receiver integer;
  payment numeric;
  next_id uuid;
  ids jsonb := '[]';
  saved_transfers jsonb := '[]';
begin
  perform public.assert_group_member(p_group_id, array['owner', 'admin']);
  perform public.assert_group_accepts_new_debt(p_group_id);
  if p_total_amount is null or p_total_amount <= 0
    or p_total_amount::text in ('NaN', 'Infinity', '-Infinity')
    or p_total_amount <> round(p_total_amount, 2)
    or nullif(trim(p_note), '') is null or p_expense_date is null
    or p_split_method is null or p_split_method not in ('equal', 'percentage', 'amount')
  then raise exception 'Enter valid expense details'; end if;
  if p_participants is null or jsonb_typeof(p_participants) <> 'array'
    or jsonb_array_length(p_participants) < 2 or jsonb_array_length(p_participants) > 1000
  then raise exception 'Select at least two people for this expense'; end if;

  if exists (
    select 1 from jsonb_to_recordset(p_participants)
      as p("personId" uuid, "paidAmount" numeric, "shareAmount" numeric)
    left join public.group_members m on m.group_id = p_group_id and m.user_id = p."personId"
    where m.id is null or m.status <> 'active' or m.archived_at is not null
      or p."paidAmount" is null or p."shareAmount" is null
      or p."paidAmount" < 0 or p."shareAmount" < 0
      or p."paidAmount" > p_total_amount or p."shareAmount" > p_total_amount
      or p."paidAmount" <> round(p."paidAmount", 2)
      or p."shareAmount" <> round(p."shareAmount", 2)
  ) then raise exception 'Check the people, payments, and shares'; end if;
  if (select count(distinct p ->> 'personId') from jsonb_array_elements(p_participants) p)
      <> jsonb_array_length(p_participants)
    or (select sum((p ->> 'paidAmount')::numeric) from jsonb_array_elements(p_participants) p) <> p_total_amount
    or (select sum((p ->> 'shareAmount')::numeric) from jsonb_array_elements(p_participants) p) <> p_total_amount
  then raise exception 'Payments and shares must each add up to the expense total'; end if;

  select jsonb_agg(jsonb_build_object(
    'personId', u.id, 'name', coalesce(m.display_name, u.name), 'email', u.email,
    'paidAmount', (p ->> 'paidAmount')::numeric, 'shareAmount', (p ->> 'shareAmount')::numeric
  ) order by position),
    array_agg(u.id order by position),
    array_agg(((p ->> 'paidAmount')::numeric - (p ->> 'shareAmount')::numeric) * 100 order by position)
  into participants, people, balances
  from jsonb_array_elements(p_participants) with ordinality as entry(p, position)
  join public.app_users u on u.id = (p ->> 'personId')::uuid
  join public.group_members m on m.group_id = p_group_id and m.user_id = u.id;
  select * into actor from public.app_users where id = public.current_app_user_id();

  insert into public.expense_history
    (id, group_id, note, expense_date, total_amount, split_method, participants, created_by_name, source)
  values (batch, p_group_id, trim(p_note), p_expense_date, p_total_amount,
    p_split_method, participants, actor.name, 'expense');

  -- Compute settlements on the server using integer paise. Clients cannot save
  -- an expense whose resulting debts disagree with its payment/share ledger.
  for payer in 1..cardinality(people) loop
    if balances[payer] >= 0 then continue; end if;
    for receiver in 1..cardinality(people) loop
      if balances[receiver] <= 0 then continue; end if;
      payment := least(-balances[payer], balances[receiver]);
      next_id := public.create_group_debt(p_group_id, people[payer], people[receiver],
        payment / 100, p_note, p_expense_date, batch);
      ids := ids || jsonb_build_array(next_id);
      saved_transfers := saved_transfers || jsonb_build_array(jsonb_build_object(
        'id', next_id, 'debtorId', people[payer], 'creditorId', people[receiver],
        'debtorName', participants -> (payer - 1) ->> 'name',
        'creditorName', participants -> (receiver - 1) ->> 'name', 'amount', payment / 100
      ));
      balances[payer] := balances[payer] + payment;
      balances[receiver] := balances[receiver] - payment;
      exit when balances[payer] = 0;
    end loop;
  end loop;
  update public.expense_history set transfers = saved_transfers
    where group_id = p_group_id and id = batch;
  perform public.record_audit_event(p_group_id, 'expense.created', 'expense', batch::text,
    jsonb_build_object('totalAmount', p_total_amount, 'debtIds', ids));
  return ids;
end;
$$;

create function public.list_group_expense_history(
  p_group_id uuid, p_page integer default 1, p_page_size integer default 20,
  p_search text default ''
)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  page_num integer := greatest(coalesce(p_page, 1), 1);
  page_size integer := least(greatest(coalesce(p_page_size, 20), 1), 20);
  total_count integer;
  page_count integer;
  rows jsonb;
begin
  perform public.assert_group_member(p_group_id);
  with visible as (
    select h.* from public.expense_history h
    where h.group_id = p_group_id
      and h.created_at >= public.group_subscription_history_start(p_group_id)
      and (nullif(trim(p_search), '') is null
        or h.note ilike '%' || trim(p_search) || '%'
        or exists (select 1 from jsonb_array_elements(h.participants) p
          where p ->> 'name' ilike '%' || trim(p_search) || '%')
        or exists (select 1 from jsonb_array_elements(h.transfers) t
          where t ->> 'debtorName' ilike '%' || trim(p_search) || '%'
            or t ->> 'creditorName' ilike '%' || trim(p_search) || '%'))
  ), counted as (select count(*)::integer as total from visible), paged as (
    select * from visible order by created_at desc, id limit page_size offset (page_num - 1) * page_size
  )
  select (select total from counted), coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'note', note, 'expenseDate', expense_date, 'totalAmount', total_amount,
    'splitMethod', split_method, 'participants', participants, 'transfers', transfers,
    'createdByName', created_by_name, 'createdAt', created_at, 'source', source
  ) order by created_at desc, id), '[]'::jsonb) into total_count, rows from paged;
  page_count := greatest(ceil(total_count::numeric / page_size), 1);
  return jsonb_build_object('expenses', rows, 'pagination', jsonb_build_object(
    'page', page_num, 'pageSize', page_size, 'total', total_count, 'totalPages', page_count
  ));
end;
$$;

revoke all on function public.retain_legacy_expense_history() from public, anon, authenticated;
revoke all on function public.create_group_expense(uuid, text, date, numeric, text, jsonb) from public, anon, authenticated;
revoke all on function public.list_group_expense_history(uuid, integer, integer, text) from public, anon, authenticated;
grant execute on function public.create_group_expense(uuid, text, date, numeric, text, jsonb) to anon, authenticated;
grant execute on function public.list_group_expense_history(uuid, integer, integer, text) to anon, authenticated;

commit;
