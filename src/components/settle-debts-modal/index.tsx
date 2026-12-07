import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import Modal from '../modal'
import { formatDebtDate, formatRupee } from '../../lib/debt-utils'
import type { Debt } from '../../types/debt'

type SettleDebtsModalProps = {
  isOpen: boolean
  debts: Debt[]
  subjectName: string
  isSelf: boolean
  onClose: () => void
}

const SettleDebtsModal = ({
  isOpen,
  debts,
  subjectName,
  isSelf,
  onClose,
}: SettleDebtsModalProps) => {
  const contentRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!isOpen) return
    const previousFocus = document.activeElement
    const content = contentRef.current
    const focusable = () =>
      Array.from(
        content?.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled)',
        ) ?? [],
      )
    focusable()[0]?.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current()
      if (event.key !== 'Tab') return
      const elements = focusable()
      const first = elements[0]
      const last = elements[elements.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus()
      }
    }
  }, [isOpen])

  return (
    <Modal isOpen={isOpen} onClose={onClose} ariaLabel="Settle a debt">
      <div ref={contentRef}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-high">Settle a debt</h2>
            <p className="mt-2 text-sm text-medium">
              Choose a payment to continue. Each debt is settled separately.
            </p>
          </div>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
        {!isSelf ? (
          <p className="mt-4 text-sm text-medium">
            Only {subjectName} can complete these payments.
          </p>
        ) : null}
        <ul className="mt-5 space-y-3">
          {debts.map((debt) => (
            <li
              key={debt.id}
              className="rounded-2xl border border-emerald-100 bg-white/70 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold break-words text-high">
                    Pay {debt.creditorName}
                  </p>
                  <p className="mt-1 text-xl font-bold text-high">
                    {formatRupee(debt.amount)}
                  </p>
                </div>
                <Link
                  to={`/pay-debt/${debt.groupId}/${debt.id}#pay`}
                  className="btn-primary shrink-0 text-sm"
                  aria-label={`Pay ${formatRupee(debt.amount)} to ${debt.creditorName}`}
                  onClick={onClose}
                >
                  Continue
                </Link>
              </div>
              {debt.note ? (
                <p className="mt-2 text-sm break-words text-medium">
                  {debt.note}
                </p>
              ) : null}
              <p className="mt-2 text-xs text-low">
                Added {formatDebtDate(debt.createdAt)}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  )
}

export default SettleDebtsModal
