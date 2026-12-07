import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import AppHeader from '../app-header'
import Pagination from '../pagination'
import { useAuth } from '../../hooks/use-auth'
import { formatDebtDate, formatRupee } from '../../lib/debt-utils'
import { listExpenseHistory } from '../../services/expenses.service'
import type { ExpenseHistoryEntry } from '../../types/expense'
import type { PaginationMeta } from '../../types/pagination'

const SPLIT_LABELS = {
  equal: 'Split equally',
  percentage: 'Split by percentage',
  amount: 'Split by amount',
}

const ExpenseBreakdown = ({ expense }: { expense: ExpenseHistoryEntry }) => (
  <details className="glass-card group overflow-hidden">
    <summary className="flex cursor-pointer list-none flex-col items-stretch justify-between gap-4 p-5 sm:flex-row sm:items-center sm:p-6 [&::-webkit-details-marker]:hidden">
      <div className="min-w-0 flex-1">
        <p className="section-label">
          {expense.expenseDate
            ? formatDebtDate(expense.expenseDate)
            : 'Date not recorded'}
        </p>
        <h2 className="mt-2 text-lg font-semibold break-words text-high">
          {expense.note || 'Shared expense'}
        </h2>
        <p className="mt-2 text-xs text-low">
          {expense.source === 'expense'
            ? `${expense.participants.length} people · ${SPLIT_LABELS[expense.splitMethod!]}`
            : 'Older expense · Saved debt breakdown'}
        </p>
      </div>
      <div className="flex items-center justify-between gap-3 sm:block sm:text-right">
        <p
          className={`${expense.totalAmount === null ? 'text-sm' : 'text-xl sm:text-2xl'} font-bold text-high`}
        >
          {expense.totalAmount === null
            ? 'Total not recorded'
            : formatRupee(expense.totalAmount)}
        </p>
        <span className="mt-2 inline-flex items-center gap-2 text-sm font-semibold text-emerald-deep">
          <span className="group-open:hidden">View breakdown</span>
          <span className="hidden group-open:inline">Hide breakdown</span>
          <span aria-hidden="true" className="transition group-open:rotate-180">
            ⌄
          </span>
        </span>
      </div>
    </summary>
    <div className="border-t border-divider px-5 pb-5 sm:px-6 sm:pb-6">
      <p className="mt-4 text-xs text-low">
        Added {formatDebtDate(expense.createdAt)} by {expense.createdByName}
      </p>
      {expense.source === 'legacy' ? (
        <p className="mt-4 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
          This expense was added before full expense details were saved. The
          original bill total, who paid the bill, and each person’s share are
          unavailable. The saved transfers below show the available debt
          details.
        </p>
      ) : (
        <>
          <h3 className="mt-5 text-base font-semibold text-high">
            Who paid and everyone’s share
          </h3>
          <div className="mt-3 overflow-x-auto rounded-2xl border border-divider">
            <table className="w-full text-sm">
              <caption className="sr-only">
                Payment and share breakdown for {expense.note}
              </caption>
              <thead className="bg-emerald/5 text-low">
                <tr>
                  <th scope="col" className="px-4 py-3 text-left font-medium">
                    Person
                  </th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">
                    Paid
                  </th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">
                    Share
                  </th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">
                    Balance
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-divider">
                {expense.participants.map((person) => {
                  const net =
                    Math.round((person.paidAmount - person.shareAmount) * 100) /
                    100
                  return (
                    <tr key={person.personId}>
                      <th
                        scope="row"
                        className="px-4 py-3 text-left font-medium text-high"
                      >
                        {person.name}
                      </th>
                      <td className="px-4 py-3 text-right whitespace-nowrap text-high">
                        {formatRupee(person.paidAmount)}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap text-high">
                        {formatRupee(person.shareAmount)}
                      </td>
                      <td
                        className={`px-4 py-3 text-right whitespace-nowrap ${net < 0 ? 'text-danger' : net > 0 ? 'text-emerald-deep' : 'text-low'}`}
                      >
                        {net === 0
                          ? 'Even'
                          : `${net > 0 ? 'Gets' : 'Gives'} ${formatRupee(Math.abs(net))}`}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot className="border-t border-divider bg-emerald/5 font-semibold text-high">
                <tr>
                  <th scope="row" className="px-4 py-3 text-left">
                    Total
                  </th>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    {formatRupee(expense.totalAmount ?? 0)}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    {formatRupee(expense.totalAmount ?? 0)}
                  </td>
                  <td className="px-4 py-3 text-right">Even</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
      <h3 className="mt-5 text-base font-semibold text-high">
        Original debt breakdown
      </h3>
      <p className="mt-1 text-xs text-low">
        These amounts explain this expense when it was added. Current payment
        status and simplified balances are on the Debts page.
      </p>
      {expense.transfers.length ? (
        <ul className="mt-3 space-y-2">
          {expense.transfers.map((transfer) => (
            <li
              key={transfer.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald/5 px-4 py-3 text-sm"
            >
              <span className="min-w-0 break-words text-medium">
                <strong className="font-semibold text-high">
                  {transfer.debtorName}
                </strong>
                {' → '}
                <strong className="font-semibold text-high">
                  {transfer.creditorName}
                </strong>
              </span>
              <span className="font-semibold text-high">
                {formatRupee(transfer.amount)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-medium">
          Everyone paid their own share. No debts were needed.
        </p>
      )}
    </div>
  </details>
)

const ExpenseHistoryContent = ({ groupId }: { groupId: string }) => {
  const { activeGroup, logout } = useAuth()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<{
    key: string
    expenses: ExpenseHistoryEntry[]
    pagination: PaginationMeta | null
    error: string
  } | null>(null)
  const requestKey = JSON.stringify([groupId, page, query, retry])

  useEffect(() => {
    if (search.trim() === query) return
    const timer = window.setTimeout(() => {
      setQuery(search.trim())
      setPage(1)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [search, query])

  useEffect(() => {
    let cancelled = false
    listExpenseHistory(groupId, page, query)
      .then((result) => {
        if (cancelled) return
        setResult({ ...result, key: requestKey, error: '' })
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setResult({
            key: requestKey,
            expenses: [],
            pagination: null,
            error:
              err instanceof Error
                ? err.message
                : 'Could not load expense history.',
          })
      })
    return () => {
      cancelled = true
    }
  }, [groupId, page, query, retry, requestKey])

  const waitingForSearch = search.trim() !== query
  const isLoading = result?.key !== requestKey || waitingForSearch
  const error = isLoading ? '' : result?.error
  const expenses = result?.expenses ?? []

  return (
    <div className="page-shell">
      <AppHeader
        title="Expense history"
        subtitle="What it was for, who paid, and how everyone shared it."
        actions={
          <Link to="/debt-overview" className="btn-secondary">
            Back to debts
          </Link>
        }
        onLogout={() => {
          void logout()
          navigate('/login', { replace: true })
        }}
      />
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-high">Past expenses</h2>
            <p className="mt-1 text-sm text-low">
              All available history for this group, including settled expenses.
              Your group’s plan includes{' '}
              {activeGroup?.subscription.historyMonths ?? 1} months of history.
            </p>
          </div>
          <label className="block shrink-0 text-sm font-medium text-medium sm:w-72">
            Search expenses or people
            <input
              className="input-field mt-2"
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
              }}
              placeholder="Dinner, cab, a person’s name…"
            />
          </label>
        </div>
        {error ? (
          <div className="alert-error" role="alert">
            <p>{error}</p>
            <button
              type="button"
              className="btn-secondary mt-3"
              onClick={() => {
                setRetry((value) => value + 1)
              }}
            >
              Try again
            </button>
          </div>
        ) : isLoading || waitingForSearch ? (
          <div
            className="space-y-4"
            role="status"
            aria-label="Loading expense history"
          >
            {[0, 1, 2].map((index) => (
              <div
                key={index}
                className="glass-card h-36 animate-pulse bg-white/70"
              />
            ))}
            <span className="sr-only">Loading expense history…</span>
          </div>
        ) : expenses.length === 0 ? (
          <div className="glass-card px-6 py-12 text-center">
            <h3 className="text-lg font-semibold text-high">
              {query
                ? 'No matching expenses'
                : 'No expenses in this history period'}
            </h3>
            <p className="mt-2 text-sm text-low">
              {query
                ? 'Try another description or person’s name.'
                : 'New shared expenses will appear here with their full breakdown.'}
            </p>
          </div>
        ) : (
          <>
            <div className="space-y-4">
              {expenses.map((expense) => (
                <ExpenseBreakdown key={expense.id} expense={expense} />
              ))}
            </div>
            <div className="mt-6">
              {result?.pagination ? (
                <Pagination
                  pagination={result.pagination}
                  itemLabel="expenses"
                  onPageChange={(next) => {
                    setPage(next)
                  }}
                />
              ) : null}
            </div>
          </>
        )}
      </main>
    </div>
  )
}

const ExpenseHistory = () => {
  const { activeGroup } = useAuth()
  return activeGroup ? (
    <ExpenseHistoryContent key={activeGroup.id} groupId={activeGroup.id} />
  ) : null
}

export default ExpenseHistory
