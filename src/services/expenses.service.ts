import { supabase } from '../lib/supabase'
import type { ExpenseHistoryEntry } from '../types/expense'
import type { PaginationMeta } from '../types/pagination'

export const expenseHistoryError = (message?: string) =>
  message?.includes('schema cache') ||
  message?.includes('Could not find the function')
    ? 'Expense history needs a database update. Apply the expense history migration, then try again.'
    : message || 'Could not load expense history.'

export const listExpenseHistory = async (
  groupId: string,
  page: number,
  search: string,
): Promise<{ expenses: ExpenseHistoryEntry[]; pagination: PaginationMeta }> => {
  const { data, error } = await supabase.rpc('list_group_expense_history', {
    p_group_id: groupId,
    p_page: page,
    p_page_size: 20,
    p_search: search.trim(),
  })
  if (error || !data) throw new Error(expenseHistoryError(error?.message))
  return data
}
