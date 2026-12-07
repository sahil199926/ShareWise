import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { QRCodeSVG } from 'qrcode.react'
import Logo from '../logo'
import { useAuth } from '../../hooks/use-auth'
import { formatRupee } from '../../lib/debt-utils'
import { copyTextToClipboard } from '../../lib/clipboard'
import { isDebtDebtor } from '../../lib/debt-permissions'
import {
  buildUpiPaymentRequest,
  buildUpiPaymentUrl,
  isValidUpiId,
  normalizeUpiId,
  type UpiApp,
} from '../../lib/upi'
import {
  getDebt,
  getDebtPayeeUpi,
  requestDebtClose,
} from '../../services/debts.service'
import { notifyDebtMail } from '../../services/mail.service'
import { DEBT_STATUS, type Debt } from '../../types/debt'

const platform = () => {
  if (/Android/i.test(navigator.userAgent)) return 'android'
  if (/iPad|iPhone|iPod/i.test(navigator.userAgent)) return 'ios'
  return null
}

const PayDebtContent = ({ groupId, id }: { groupId: string; id: string }) => {
  const { user } = useAuth()
  const [debt, setDebt] = useState<Debt | null>(null)
  const [payeeUpi, setPayeeUpi] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isRequesting, setIsRequesting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [showApps, setShowApps] = useState(false)
  const [copyNotice, setCopyNotice] = useState('')
  const device = platform()

  useEffect(() => {
    let cancelled = false
    getDebt(groupId, id)
      .then(async (nextDebt) => {
        if (cancelled) return
        setDebt(nextDebt)
        if (
          nextDebt?.status === DEBT_STATUS.OPEN &&
          user?.email &&
          isDebtDebtor(nextDebt, user.email)
        ) {
          const upi = await getDebtPayeeUpi(groupId, id)
          if (!cancelled) setPayeeUpi(upi)
        }
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setError(
            err instanceof Error ? err.message : 'Could not load this payment',
          )
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [groupId, id, user?.email])

  useEffect(() => {
    if (isLoading || !debt || debt.status !== DEBT_STATUS.OPEN) return
    const section = window.location.hash.slice(1)
    if (section !== 'pay' && section !== 'report-paid') return
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(section)?.scrollIntoView({ block: 'start' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [debt, isLoading])

  const isPayer = Boolean(debt && user?.email && isDebtDebtor(debt, user.email))
  const validUpi = Boolean(payeeUpi?.trim() && isValidUpiId(payeeUpi))
  const qrPaymentLink =
    debt &&
    payeeUpi &&
    validUpi &&
    Number.isFinite(debt.amount) &&
    debt.amount > 0
      ? buildUpiPaymentRequest(
          payeeUpi,
          debt.creditorName,
          debt.amount,
          debt.id,
        )
      : null

  const copyPaymentDetail = async (value: string, label: string) => {
    try {
      const copied = await copyTextToClipboard(value)
      setCopyNotice(
        copied
          ? `${label} copied. Paste it in your UPI app.`
          : `Could not copy ${label.toLowerCase()}. Select and copy it from the payment details above.`,
      )
    } catch {
      setCopyNotice(
        `Could not copy ${label.toLowerCase()}. Select and copy it from the payment details above.`,
      )
    }
  }

  const reportPaid = async () => {
    if (!debt || !isPayer || debt.status !== DEBT_STATUS.OPEN) return
    setIsRequesting(true)
    setError('')
    setNotice('')
    try {
      const updated = await requestDebtClose(groupId, debt.id)
      setDebt(updated)
      const mail = await notifyDebtMail('payment_requested', updated)
      setNotice(
        mail.sent
          ? `${updated.creditorName} was emailed to confirm the payment.`
          : `Your request was saved. ${mail.message}`,
      )
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Could not send the request',
      )
    } finally {
      setIsRequesting(false)
    }
  }

  const openUpiApp = (app: UpiApp) => {
    if (!debt || !payeeUpi || !device) return
    try {
      const url = buildUpiPaymentUrl(
        app,
        device,
        payeeUpi,
        debt.creditorName,
        debt.amount,
        debt.id,
      )
      setNotice(
        'If the app cannot open or declines this link, use “Copy UPI ID” or the QR code below to pay from inside your UPI app. Return here only after payment succeeds.',
      )
      window.location.href = url
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Could not open the UPI app',
      )
    }
  }

  return (
    <div className="page-shell">
      <header className="border-b border-white/50 bg-white/45 backdrop-blur-xl">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <Logo size="md" />
          <Link to="/debt-overview" className="btn-secondary">
            Your debts
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-xl px-4 py-10 sm:px-6">
        <section className="glass-card p-6 sm:p-8">
          <p className="section-label">Your payment</p>
          {isLoading ? (
            <p className="mt-4 text-sm text-low">Loading this karja...</p>
          ) : null}
          {error ? (
            <p className="alert-error mt-4" role="alert">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p
              className="mt-4 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900"
              role="status"
            >
              {notice}
            </p>
          ) : null}
          {!isLoading && !debt && !error ? (
            <p className="mt-4 text-sm text-medium">
              This payment link is not valid or is no longer available.
            </p>
          ) : null}
          {debt && !isPayer ? (
            <>
              <h1 className="mt-3 text-2xl font-semibold text-high">
                Only {debt.debtorName} can pay this karja
              </h1>
              <p className="mt-3 text-sm text-medium">
                Sign in as the person who owes this payment.
              </p>
            </>
          ) : null}
          {debt && isPayer ? (
            <>
              <h1 className="mt-3 text-2xl font-semibold text-high">
                Pay {debt.creditorName}
              </h1>
              <p className="mt-3 text-4xl font-bold text-[#b91c1c]">
                {formatRupee(debt.amount)}
              </p>
              {debt.note ? (
                <p className="mt-3 text-sm text-medium">{debt.note}</p>
              ) : null}
              {debt.status === DEBT_STATUS.CLOSED ? (
                <p className="mt-6 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">
                  This payment has been confirmed and closed.
                </p>
              ) : debt.status === DEBT_STATUS.CLOSE_REQUESTED ? (
                <p className="mt-6 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">
                  Waiting for {debt.creditorName} to confirm your payment.
                </p>
              ) : (
                <>
                  <div
                    id="pay"
                    className="mt-7 rounded-2xl border border-emerald-100 bg-white/70 p-5"
                  >
                    <h2 className="text-lg font-semibold text-high">Pay now</h2>
                    {validUpi ? (
                      <>
                        <p className="mt-2 text-sm text-medium">
                          Send {formatRupee(debt.amount)} to {debt.creditorName}{' '}
                          at{' '}
                          <span className="font-semibold break-all select-all">
                            {payeeUpi}
                          </span>
                          .
                        </p>
                        <p className="mt-3 text-sm text-medium">
                          Open your UPI app, choose to pay a UPI ID, paste the
                          ID above and enter {formatRupee(debt.amount)}. Verify
                          the receiver before paying.
                        </p>
                        <div className="mt-4 flex flex-wrap gap-2">
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() =>
                              void copyPaymentDetail(
                                normalizeUpiId(payeeUpi ?? ''),
                                'UPI ID',
                              )
                            }
                          >
                            Copy UPI ID
                          </button>
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() =>
                              void copyPaymentDetail(
                                debt.amount.toFixed(2),
                                'Amount',
                              )
                            }
                          >
                            Copy amount
                          </button>
                        </div>
                        {copyNotice ? (
                          <p className="mt-3 text-sm text-medium" role="status">
                            {copyNotice}
                          </p>
                        ) : null}
                        {qrPaymentLink ? (
                          <details
                            className="mt-5"
                            open={device ? undefined : true}
                          >
                            <summary className="cursor-pointer text-sm font-semibold text-high">
                              {device
                                ? 'Show payment QR code'
                                : 'Scan with any UPI app'}
                            </summary>
                            <div className="mt-3 flex flex-col items-center rounded-2xl bg-white p-4 text-center">
                              <QRCodeSVG
                                value={qrPaymentLink}
                                size={220}
                                marginSize={4}
                                level="M"
                                title={`Pay ${formatRupee(debt.amount)} to ${debt.creditorName}`}
                                className="h-auto max-w-full"
                              />
                              <p className="mt-3 text-xs text-medium">
                                {device
                                  ? 'Take a screenshot of this QR code. Open your UPI app’s scanner and choose the image from your photos, if supported. You can also scan it using another phone.'
                                  : 'Scan this code with your phone to fill in the payment details.'}{' '}
                                Confirm the receiver and amount in your UPI app
                                before paying.
                              </p>
                            </div>
                          </details>
                        ) : null}
                        {device ? (
                          <>
                            <button
                              type="button"
                              className="btn-secondary mt-4"
                              onClick={() => setShowApps((current) => !current)}
                              aria-expanded={showApps}
                            >
                              Try opening a UPI app
                            </button>
                            {showApps ? (
                              <div className="mt-4 grid gap-2 sm:grid-cols-2">
                                <button
                                  type="button"
                                  className="btn-secondary"
                                  onClick={() => openUpiApp('any')}
                                >
                                  Any UPI app
                                </button>
                                <button
                                  type="button"
                                  className="btn-secondary flex items-center justify-center gap-2"
                                  onClick={() => openUpiApp('google-pay')}
                                >
                                  <img
                                    src="/google-pay-mark.svg"
                                    alt=""
                                    className="h-10 w-16 object-contain"
                                    aria-hidden="true"
                                  />
                                  Google Pay
                                </button>
                                <button
                                  type="button"
                                  className="btn-secondary flex items-center justify-center gap-2"
                                  onClick={() => openUpiApp('phonepe')}
                                >
                                  <img
                                    src="/phonepe-mark.svg"
                                    alt=""
                                    className="h-7 w-7"
                                    aria-hidden="true"
                                  />
                                  PhonePe
                                </button>
                                {device === 'android' ? (
                                  <button
                                    type="button"
                                    className="btn-secondary"
                                    onClick={() => openUpiApp('paytm')}
                                  >
                                    Paytm
                                  </button>
                                ) : null}
                              </div>
                            ) : null}
                          </>
                        ) : null}
                        <p className="mt-4 text-xs text-low">
                          Payment link declined for security reasons? This
                          decision comes from your UPI app or bank. Use the UPI
                          ID or QR option suggested by the app. If it still
                          declines, contact the app’s support.
                        </p>
                      </>
                    ) : (
                      <p className="mt-2 text-sm text-medium">
                        {error
                          ? 'UPI details could not be loaded. Please try again later or pay another way.'
                          : `${debt.creditorName} has not added a UPI ID yet. Ask them to add one in their profile, or pay them another way.`}
                      </p>
                    )}
                    <p className="mt-4 text-xs text-low">
                      Opening a UPI app does not confirm payment here. Check the
                      receiver, amount and UPI ID in the app before paying.
                    </p>
                  </div>
                  <div
                    id="report-paid"
                    className="mt-6 border-t border-emerald-100 pt-6"
                  >
                    <h2 className="text-lg font-semibold text-high">
                      Already paid?
                    </h2>
                    <p className="mt-2 text-sm text-medium">
                      Ask {debt.creditorName} to confirm they received the
                      money.
                    </p>
                    <button
                      type="button"
                      className="btn-secondary mt-4"
                      disabled={isRequesting}
                      onClick={() => void reportPaid()}
                    >
                      {isRequesting ? 'Sending request…' : 'Yes, I have paid'}
                    </button>
                  </div>
                </>
              )}
            </>
          ) : null}
        </section>
      </main>
    </div>
  )
}

const PayDebt = () => {
  const { groupId = '', id = '' } = useParams()
  return <PayDebtContent key={`${groupId}/${id}`} groupId={groupId} id={id} />
}

export default PayDebt
