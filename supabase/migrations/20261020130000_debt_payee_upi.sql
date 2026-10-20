begin;

-- Only the debtor can read the receiver's UPI ID for this specific debt.
-- The amount and status continue to come from get_group_debt, never the URL.
create or replace function public.get_debt_payee_upi(p_group_id uuid, p_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  payee_upi text;
begin
  perform public.assert_group_member(p_group_id);

  select creditor.upi_id into payee_upi
  from public.debts debt
  join public.app_users creditor on creditor.id = debt.creditor_id
  where debt.group_id = p_group_id
    and debt.id = p_id
    and debt.debtor_id = public.current_app_user_id()
    and debt.status = 'open'
    and debt.created_at >= public.group_subscription_history_start(p_group_id);

  if not found then
    raise exception 'This payment is not available to you';
  end if;

  return payee_upi;
end;
$$;

revoke all on function public.get_debt_payee_upi(uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_debt_payee_upi(uuid, uuid) to anon, authenticated;

commit;
