-- Repair installations that already applied the cleanup migration before its
-- Firebase role grants were corrected. This changes no debts or memberships.
begin;

-- Keep the internal planner private. Entry points authenticate the verified
-- Firebase identity and check owner/admin membership through assert_group_member.
revoke all on function public.plan_debt_cleanup(jsonb) from public, anon, authenticated;
revoke all on function public.preview_group_debt_cleanup(uuid, uuid[]) from public;
revoke all on function public.apply_group_debt_cleanup(uuid, uuid[], text) from public;
grant execute on function public.preview_group_debt_cleanup(uuid, uuid[]) to anon, authenticated;
grant execute on function public.apply_group_debt_cleanup(uuid, uuid[], text) to anon, authenticated;

commit;
