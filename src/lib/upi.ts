export const UPI_ID_PATTERN =
  /^[a-z0-9][a-z0-9._-]{1,255}@[a-z0-9][a-z0-9.-]{1,63}$/i

export const normalizeUpiId = (value: string) => value.trim().toLowerCase()

export const isValidUpiId = (value: string) => {
  const normalized = normalizeUpiId(value)
  return normalized === '' || UPI_ID_PATTERN.test(normalized)
}

export type UpiApp = 'any' | 'google-pay' | 'phonepe' | 'paytm'

const androidPackages: Record<Exclude<UpiApp, 'any'>, string> = {
  'google-pay': 'com.google.android.apps.nbu.paisa.user',
  phonepe: 'com.phonepe.app',
  paytm: 'net.one97.paytm',
}

export const buildUpiPaymentRequest = (
  payeeUpiId: string,
  payeeName: string,
  amount: number,
  debtId: string,
) => {
  const upiId = normalizeUpiId(payeeUpiId)
  if (!upiId || !isValidUpiId(upiId))
    throw new Error('Receiver UPI ID is invalid')
  if (!Number.isFinite(amount) || amount <= 0)
    throw new Error('Payment amount is invalid')

  const params = new URLSearchParams({
    pa: upiId,
    pn: payeeName.trim(),
    am: amount.toFixed(2),
    cu: 'INR',
    tn: `Karja Tracker ${debtId.slice(0, 8)}`,
  }).toString()

  return `upi://pay?${params}`
}

export const buildUpiPaymentUrl = (
  app: UpiApp,
  platform: 'android' | 'ios',
  payeeUpiId: string,
  payeeName: string,
  amount: number,
  debtId: string,
) => {
  const request = buildUpiPaymentRequest(payeeUpiId, payeeName, amount, debtId)
  const params = request.slice('upi://pay?'.length)

  if (platform === 'android' && app !== 'any') {
    return `intent://pay?${params}#Intent;scheme=upi;package=${androidPackages[app]};end`
  }
  if (platform === 'ios' && app === 'google-pay') {
    return `gpay://upi/pay?${params}`
  }
  if (platform === 'ios' && app === 'phonepe') {
    return `ppe://pay?${params}`
  }
  return request
}
