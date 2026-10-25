begin;

-- The reminder job needs the debt's group for the existing authenticated
-- payment page, and only a flag for whether the receiver has a UPI ID.
-- Keep the UPI ID itself out of reminder payloads and email links.
create or replace function public.daily_reminder_candidates()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'debt_id', debt.id,
        'group_id', debt.group_id,
        'debtor_id', debtor.id,
        'debtor_name', debtor.name,
        'debtor_email', debtor.email,
        'creditor_name', creditor.name,
        'has_payee_upi', nullif(btrim(creditor.upi_id), '') is not null,
        'amount', debt.amount,
        'note', debt.note,
        'created_at', debt.created_at
      )
      order by debtor.name, creditor.name, debt.created_at
    ),
    '[]'::jsonb
  )
  from public.debts debt
  join public.app_users debtor on debtor.id = debt.debtor_id
  join public.app_users creditor on creditor.id = debt.creditor_id
  where debt.status = 'open';
$$;

revoke all on function public.daily_reminder_candidates()
from public, anon, authenticated;
grant execute on function public.daily_reminder_candidates() to service_role;

commit;
