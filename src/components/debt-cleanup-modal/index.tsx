import { useEffect, useRef, useState } from 'react'
import { formatDebtDate, formatRupee } from '../../lib/debt-utils'
import type { DebtCleanupPreview } from '../../types/debt-cleanup'
import Modal from '../modal'

type Props = {
  preview: DebtCleanupPreview
  isApplying: boolean
  error: string
  onClose: () => void
  onApply: () => void
}

const DebtCleanupModal = ({
  preview,
  isApplying,
  error,
  onClose,
  onApply,
}: Props) => {
  const [accepted, setAccepted] = useState(false)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true })
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isApplying) onClose()
      if (event.key !== 'Tab') return
      const panel = cancelRef.current?.closest('[role="dialog"]')
      const controls = Array.from(
        panel?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), summary, [href], [tabindex="0"]',
        ) ?? [],
      ).filter((element) => element.getClientRects().length > 0)
      const first = controls[0]
      const last = controls.at(-1)
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isApplying, onClose])

  return (
    <Modal
      isOpen
      ariaLabel="Review debt cleanup"
      panelClassName="sm:max-w-3xl!"
      onClose={isApplying ? undefined : onClose}
    >
      <p className="section-label">Admin debt cleanup</p>
      <h2
        ref={titleRef}
        tabIndex={-1}
        className="mt-2 text-2xl font-semibold text-high outline-none"
      >
        Simpler payments, same balances
      </h2>
      <p className="mt-2 text-sm text-medium">
        Only the {preview.originalCount} selected open debts are included.
        Opposite debts cancel out and payments can move between people to settle
        their net balances. No money is transferred by this action.
      </p>
      <div className="mt-5 grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-emerald-50 p-4">
          <p className="text-xs text-medium">Payments to make</p>
          <p className="mt-1 text-xl font-bold text-high">
            {preview.originalCount} → {preview.suggestedCount}
          </p>
        </div>
        <div className="rounded-2xl bg-emerald-50 p-4">
          <p className="text-xs text-medium">Total money to send</p>
          <p className="mt-1 text-lg font-semibold text-high">
            {formatRupee(preview.originalTotal)} →{' '}
            {formatRupee(preview.suggestedTotal)}
          </p>
        </div>
      </div>
      <h3 className="mt-6 font-semibold text-high">Suggested debts</h3>
      {preview.suggestions.length ? (
        <ul className="mt-3 space-y-2">
          {preview.suggestions.map((debt) => (
            <li
              key={`${debt.debtorId}/${debt.creditorId}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-100 bg-white/70 p-3 text-sm"
            >
              <span className="min-w-0 break-words">
                <strong>{debt.debtorName}</strong> pays{' '}
                <strong>{debt.creditorName}</strong>
              </span>
              <span className="font-bold text-high">
                {formatRupee(debt.amount)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">
          These debts cancel out completely. No replacement debts are needed.
        </p>
      )}
      <details className="mt-5 rounded-xl border border-emerald-100 p-3" open>
        <summary className="cursor-pointer text-sm font-semibold text-high">
          Everyone’s net balance stays the same
        </summary>
        <ul className="mt-3 space-y-2 text-sm text-medium">
          {preview.balances.map((person) => (
            <li
              key={person.personId}
              className="flex flex-wrap justify-between gap-2"
            >
              <span>{person.name}</span>
              <span>
                {person.netAmount === 0
                  ? 'Settled'
                  : `${person.netAmount < 0 ? 'Pays' : 'Receives'} ${formatRupee(Math.abs(person.netAmount))}`}{' '}
                · unchanged
              </span>
            </li>
          ))}
        </ul>
      </details>
      <details className="mt-3 rounded-xl border border-emerald-100 p-3">
        <summary className="cursor-pointer text-sm font-semibold text-high">
          {preview.originalCount} original debts to replace
        </summary>
        <ul className="mt-3 space-y-3 text-sm text-medium">
          {preview.sources.map((debt) => (
            <li
              key={debt.id}
              className="border-b border-emerald-50 pb-2 last:border-0"
            >
              <p>
                {debt.debtorName} → {debt.creditorName} ·{' '}
                {formatRupee(debt.amount)}
              </p>
              <p className="mt-1 break-words text-xs text-low">
                {debt.note || 'No note'}
                {debt.expenseDate
                  ? ` · ${formatDebtDate(debt.expenseDate)}`
                  : ''}
              </p>
            </li>
          ))}
        </ul>
      </details>
      {preview.canApply ? (
        <label className="mt-5 flex cursor-pointer items-start gap-3 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
          <input
            type="checkbox"
            checked={accepted}
            disabled={isApplying || Boolean(error)}
            onChange={(event) => setAccepted(event.target.checked)}
            className="mt-1 h-4 w-4 shrink-0 accent-emerald-600"
          />
          <span>
            I reviewed the suggestions. Delete these {preview.originalCount}{' '}
            original debts and{' '}
            {preview.suggestedCount
              ? `create ${preview.suggestedCount} replacement open ${preview.suggestedCount === 1 ? 'debt' : 'debts'}`
              : 'clear them without creating new debts'}
            . Original details will remain in the audit history.
          </span>
        </label>
      ) : (
        <p className="mt-5 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
          No reduction was found for this selection. Try including more related
          open debts. Nothing has changed.
        </p>
      )}
      {error ? (
        <p className="alert-error mt-4" role="alert">
          {error} Close this preview and review the selection again.
        </p>
      ) : null}
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-end">
        <button
          ref={cancelRef}
          type="button"
          className="btn-secondary"
          disabled={isApplying}
          onClick={onClose}
        >
          Keep original debts
        </button>
        <button
          type="button"
          className="btn-primary"
          disabled={
            !preview.canApply || !accepted || isApplying || Boolean(error)
          }
          onClick={onApply}
        >
          {isApplying
            ? 'Replacing debts…'
            : preview.suggestedCount
              ? 'Accept and replace debts'
              : 'Accept cancellation'}
        </button>
      </div>
    </Modal>
  )
}

export default DebtCleanupModal
