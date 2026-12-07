import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { DEBT_STATUS, type Debt } from '../../types/debt'
import { formatDebtDate, formatRupee } from '../../lib/debt-utils'
import {
  closedWithinReopenWindow,
  isDebtCreditor,
  isDebtDebtor,
  REOPEN_WINDOW_MS,
} from '../../lib/debt-permissions'
import { useAuth } from '../../hooks/use-auth'
import { avatarForEmail } from '../../services/users.service'
import Avatar from '../avatar'
import DebtStatusBadge from '../debt-status-badge'

type DebtCardProps = {
  debt: Debt
  faces?: Record<string, string | null>
  currentUserEmail?: string
  isAdmin?: boolean
  actionLoading?: boolean
  isSelected?: boolean
  selectionDisabled?: boolean
  onToggleSelection?: (debt: Debt) => void
  onDelete?: (debt: Debt) => void
  onRequestClose?: (debt: Debt) => void
  onMarkClosed?: (debt: Debt) => void
  onReopen?: (debt: Debt) => void
}

const DebtCard = ({
  debt,
  faces = {},
  currentUserEmail,
  isAdmin = false,
  actionLoading = false,
  isSelected = false,
  selectionDisabled = false,
  onToggleSelection,
  onDelete,
  onRequestClose,
  onMarkClosed,
  onReopen,
}: DebtCardProps) => {
  const { user } = useAuth()
  const email = currentUserEmail?.trim().toLowerCase() ?? ''
  const isDebtor = Boolean(email) && isDebtDebtor(debt, email)
  const isCreditor = Boolean(email) && isDebtCreditor(debt, email)
  const [now, setNow] = useState(() => Date.now())
  const canPay = isDebtor && debt.status === DEBT_STATUS.OPEN
  const canRequestClose =
    !isAdmin &&
    isDebtor &&
    debt.status === DEBT_STATUS.OPEN &&
    Boolean(onRequestClose)
  const canCreditorClose =
    !isAdmin &&
    isCreditor &&
    (debt.status === DEBT_STATUS.OPEN ||
      debt.status === DEBT_STATUS.CLOSE_REQUESTED) &&
    Boolean(onMarkClosed)
  const canPutBack =
    !isAdmin &&
    isCreditor &&
    debt.status === DEBT_STATUS.CLOSED &&
    closedWithinReopenWindow(debt, now) &&
    Boolean(onReopen)

  useEffect(() => {
    if (!canPutBack || !debt.closedAt) return
    const ends = new Date(debt.closedAt).getTime() + REOPEN_WINDOW_MS
    const delay = ends - Date.now()
    if (delay <= 0) return
    const timer = window.setTimeout(() => setNow(Date.now()), delay + 50)
    return () => window.clearTimeout(timer)
  }, [canPutBack, debt.closedAt])
  const toneClass = isDebtor
    ? 'debt-card-pay'
    : isCreditor
      ? 'debt-card-receive'
      : ''
  const amountClass = isDebtor
    ? 'text-danger'
    : isCreditor
      ? 'text-emerald-deep'
      : 'text-high'
  const giveWord =
    debt.status === DEBT_STATUS.CLOSED
      ? 'has given'
      : debt.status === DEBT_STATUS.CLOSE_REQUESTED
        ? 'is giving'
        : 'will give'

  return (
    <article
      className={`debt-card glass-card relative isolate flex h-full min-w-0 flex-col overflow-hidden ${toneClass} ${isSelected ? 'ring-2 ring-emerald-500 ring-offset-2' : ''}`}
    >
      {onToggleSelection ? (
        <button
          type="button"
          className="absolute inset-0 z-10 cursor-pointer rounded-[inherit] focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-emerald-700 disabled:cursor-default"
          aria-label={`Select debt: ${debt.debtorName} pays ${formatRupee(debt.amount)} to ${debt.creditorName}`}
          aria-pressed={isSelected}
          disabled={selectionDisabled}
          onClick={() => onToggleSelection(debt)}
        />
      ) : null}
      <div className="flex items-start justify-between gap-3 px-5 pt-5 sm:px-6 sm:pt-6">
        <div className="min-w-0">
          <p className="debt-card-eyebrow">
            {isDebtor ? 'To pay' : isCreditor ? 'To receive' : 'Amount owed'}
          </p>
          <p
            className={`mt-1 text-[1.75rem] leading-tight font-bold tracking-tight sm:text-3xl ${amountClass}`}
          >
            {formatRupee(debt.amount)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <DebtStatusBadge status={debt.status} />
          {onToggleSelection ? (
            <span
              aria-hidden="true"
              className={`flex h-5 w-5 items-center justify-center rounded-full border ${isSelected ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-emerald-200 bg-white/80'}`}
            >
              {isSelected ? (
                <svg viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5">
                  <path
                    d="m4 10 4 4 8-8"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : null}
            </span>
          ) : null}
        </div>
      </div>

      <div className="debt-card-flow mx-5 mt-5 grid min-w-0 grid-cols-[minmax(0,1fr)_1.25rem_minmax(0,1fr)] items-start gap-2 rounded-2xl px-3 py-3 sm:mx-6 sm:gap-3 sm:px-4">
        <div className="min-w-0">
          <Avatar
            name={debt.debtorName}
            avatarUrl={avatarForEmail(debt.debtorEmail, faces, user)}
            className="h-9 w-9 text-xs"
          />
          <p className="debt-card-person-label mt-2">From</p>
          <p className="break-words text-sm leading-5 font-semibold text-high">
            {debt.debtorName}
          </p>
        </div>
        <div className="flex flex-col items-center pt-2 text-low">
          <span className="sr-only">{giveWord}</span>
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            className="h-5 w-5"
          >
            <path
              d="M4 12h15m-5-5 5 5-5 5"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <div className="min-w-0 text-right">
          <Avatar
            name={debt.creditorName}
            avatarUrl={avatarForEmail(debt.creditorEmail, faces, user)}
            className="h-9 w-9 text-xs"
          />
          <p className="debt-card-person-label mt-2">To</p>
          <p className="break-words text-sm leading-5 font-semibold text-high">
            {debt.creditorName}
          </p>
        </div>
      </div>

      {debt.note ? (
        <p
          className="mx-5 mt-4 line-clamp-2 text-sm leading-5 text-medium sm:mx-6"
          title={debt.note}
        >
          {debt.note}
        </p>
      ) : null}

      <div className="debt-card-meta mx-5 mt-4 sm:mx-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <span
            className={`debt-card-date-chip ${debt.expenseDate ? 'debt-card-date-chip-expense' : ''}`}
          >
            {debt.expenseDate
              ? `Expense ${formatDebtDate(debt.expenseDate)}`
              : 'Expense date not set'}
          </span>
          <span className="debt-card-date-chip ml-auto">
            Added {formatDebtDate(debt.createdAt)}
          </span>
        </div>
        {debt.status === DEBT_STATUS.CLOSE_REQUESTED ? (
          <p className="mt-2 text-xs leading-5 text-low">
            Waiting for {debt.creditorName} to confirm
          </p>
        ) : null}
        {debt.status === DEBT_STATUS.CLOSED && debt.closedAt ? (
          <p className="mt-2 text-xs leading-5 text-low">
            Closed {formatDebtDate(debt.closedAt)}
          </p>
        ) : null}
      </div>

      {canPay ||
      canRequestClose ||
      canCreditorClose ||
      canPutBack ||
      isAdmin ? (
        <div className="debt-card-actions relative z-20 mx-5 mt-auto flex flex-wrap items-center gap-2 py-4 sm:mx-6">
          {canPay ? (
            <Link
              to={`/pay-debt/${debt.groupId}/${debt.id}#pay`}
              className="btn-primary text-xs"
            >
              Pay now
            </Link>
          ) : null}

          {canRequestClose ? (
            <button
              type="button"
              onClick={() => onRequestClose?.(debt)}
              disabled={actionLoading}
              className="btn-secondary text-xs"
            >
              I paid — please close
            </button>
          ) : null}

          {canCreditorClose ? (
            <button
              type="button"
              onClick={() => onMarkClosed?.(debt)}
              disabled={actionLoading}
              className="btn-primary text-xs"
            >
              {debt.status === DEBT_STATUS.CLOSE_REQUESTED
                ? 'Confirm close'
                : 'Mark closed'}
            </button>
          ) : null}

          {canPutBack ? (
            <button
              type="button"
              onClick={() => onReopen?.(debt)}
              disabled={actionLoading}
              className="btn-secondary text-xs"
              title="Available for 30 minutes after this was closed"
            >
              Put back
            </button>
          ) : null}

          {isAdmin && debt.status !== DEBT_STATUS.CLOSED ? (
            <button
              type="button"
              onClick={() => onMarkClosed?.(debt)}
              disabled={actionLoading}
              className="btn-primary text-xs"
            >
              Mark closed
            </button>
          ) : null}

          {isAdmin && debt.status === DEBT_STATUS.CLOSE_REQUESTED ? (
            <button
              type="button"
              onClick={() => onReopen?.(debt)}
              disabled={actionLoading}
              className="btn-secondary text-xs"
            >
              Move to open
            </button>
          ) : null}

          {isAdmin && debt.status === DEBT_STATUS.CLOSED ? (
            <button
              type="button"
              onClick={() => onReopen?.(debt)}
              disabled={actionLoading}
              className="btn-secondary text-xs"
            >
              Reopen
            </button>
          ) : null}

          {isAdmin && onDelete ? (
            <button
              type="button"
              onClick={() => onDelete(debt)}
              disabled={actionLoading}
              className="btn-danger"
            >
              Delete
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  )
}

export default DebtCard
