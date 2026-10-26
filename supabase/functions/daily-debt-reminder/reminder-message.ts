export type Candidate = {
  debt_id: string
  group_id?: string | null
  debtor_id: string
  debtor_name: string
  debtor_email: string
  creditor_name: string
  has_payee_upi?: boolean
  amount: number | string
  note: string | null
  created_at: string
}

export const REMINDER_APP_URL = 'https://dashboard.karja-tracker.com'

export const alreadyRemindedToday = (deliveries: { status: string }[]) =>
  deliveries.some((delivery) => delivery.status === 'sent')

type ReminderGroup = {
  userId: string
  name: string
  email: string
  debts: Candidate[]
}

const roastPairs = [
  [
    'Bhai phir aa gaya main… paisa abhi tak nahi diya kya?',
    'Bhej de bhai, dosti bhi rahegi aur hisaab bhi clear.',
  ],
  [
    'Phir se daily reminder… kab tak chalega yeh drama?',
    'Pay kar de ab… yeh daily soap band karna hai.',
  ],
  [
    'Roz yahi baat… ab toh bhej de na yaar.',
    'Pay kar, phir close request bhej dena.',
  ],
  [
    'Paisa pending hai aur main daily aa raha hoon… coincidence nahi hai.',
    'Bhej de aur so ja free hoke.',
  ],
  [
    'Bhai dil se dosti hai, lekin hisaab abhi bhi khula hai 😐',
    'Ab toh bas bhej de… baaki baatein baad mein.',
  ],
  [
    'Aaj phir yaad dilane aaya hoon… kitne din aur?',
    'Bhej de bhai, phir main bhi aaram karun.',
  ],
] as const

const escapeHtml = (value: unknown) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;')

const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)

const rupee = (value: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: Number.isInteger(value) ? 0 : 2,
  }).format(value)

const paymentPageUrl = (appUrl: string, debt: Candidate, section: string) => {
  if (!appUrl || !debt.group_id || !debt.debt_id) return ''
  return `${appUrl}/pay-debt/${encodeURIComponent(debt.group_id)}/${encodeURIComponent(debt.debt_id)}#${section}`
}

const linesFor = (userId: string, date: string, slot: number) => {
  // Stable across retries, but different across dates and reminder slots.
  const seed = `${userId}:${date}:${slot}`
  let hash = 0
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return roastPairs[hash % roastPairs.length]
}

export const groupCandidates = (rows: Candidate[]): ReminderGroup[] => {
  const grouped = new Map<string, ReminderGroup>()

  for (const row of rows) {
    const email = String(row.debtor_email ?? '')
      .trim()
      .toLowerCase()
    const amount = Number(row.amount)

    if (
      !row.debtor_id ||
      !row.debt_id ||
      !isEmail(email) ||
      !Number.isFinite(amount) ||
      amount <= 0
    )
      continue

    const current = grouped.get(row.debtor_id) ?? {
      userId: row.debtor_id,
      name: String(row.debtor_name || 'there').trim(),
      email,
      debts: [],
    }

    current.debts.push({ ...row, amount })
    grouped.set(row.debtor_id, current)
  }

  return [...grouped.values()]
}

export const reminderEmail = (
  group: ReminderGroup,
  appUrl: string,
  date: string,
  slot: number,
) => {
  const total = group.debts.reduce((sum, debt) => sum + Number(debt.amount), 0)
  const visibleDebts = group.debts.slice(0, 50)
  const hiddenCount = group.debts.length - visibleDebts.length
  const [lineOne, lineTwo] = linesFor(group.userId, date, slot)
  const subject = `Reminder: you have ${rupee(total)} left to pay`
  const rows = visibleDebts
    .map((debt) => {
      const note = debt.note?.trim()
        ? `<div style="padding-top:3px;color:#64748b;font-size:13px;">${escapeHtml(debt.note)}</div>`
        : ''
      return `<tr>
      <td style="padding:14px 0;border-bottom:1px solid #dcfce7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#14532d;">
        <div style="font-size:15px;font-weight:650;">${escapeHtml(debt.creditor_name)}</div>${note}
      </td>
      <td align="right" style="padding:14px 0;border-bottom:1px solid #dcfce7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:15px;font-weight:700;color:#b91c1c;white-space:nowrap;">${escapeHtml(rupee(Number(debt.amount)))}</td>
    </tr>`
    })
    .join('')
  const more = hiddenCount
    ? `<p style="margin:14px 0 0;color:#64748b;font-size:13px;">And ${hiddenCount} more open payment${hiddenCount === 1 ? '' : 's'}.</p>`
    : ''
  const actions = visibleDebts
    .map((debt) => {
      const payUrl = debt.has_payee_upi
        ? paymentPageUrl(appUrl, debt, 'pay')
        : ''
      const closeUrl = paymentPageUrl(appUrl, debt, 'report-paid')
      if (!payUrl && !closeUrl) return ''
      return `<tr><td style="padding:12px 0;border-bottom:1px solid #dcfce7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
      <div style="color:#14532d;font-size:14px;font-weight:700;margin-bottom:8px;">${escapeHtml(debt.creditor_name)} · ${escapeHtml(rupee(Number(debt.amount)))}</div>
      ${payUrl ? `<a href="${escapeHtml(payUrl)}" style="display:inline-block;background:#16a34a;color:#fff;text-decoration:none;border-radius:999px;padding:9px 15px;font-size:13px;font-weight:700;margin:0 8px 8px 0;">Pay with UPI →</a>` : ''}
      ${closeUrl ? `<a href="${escapeHtml(closeUrl)}" style="display:inline-block;color:#14532d;text-decoration:underline;font-size:13px;font-weight:650;padding:9px 0;">Already paid? Request close →</a>` : ''}
    </td></tr>`
    })
    .join('')
  const actionBlock = actions
    ? `<tr><td style="padding:4px 32px 8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${actions}</table></td></tr>`
    : appUrl
      ? `<tr><td style="padding:20px 32px 8px;"><a href="${escapeHtml(appUrl)}" style="display:inline-block;background:#16a34a;color:#fff;text-decoration:none;border-radius:999px;padding:12px 22px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:15px;font-weight:700;">Open Karja Tracker</a></td></tr>`
      : ''
  const textLines = visibleDebts.map(
    (debt) =>
      `- ${debt.creditor_name}: ${rupee(Number(debt.amount))}${debt.note?.trim() ? ` (${debt.note.trim()})` : ''}`,
  )
  if (hiddenCount) textLines.push(`- And ${hiddenCount} more`)
  const actionLines = visibleDebts.flatMap((debt) => {
    const payUrl = debt.has_payee_upi ? paymentPageUrl(appUrl, debt, 'pay') : ''
    const closeUrl = paymentPageUrl(appUrl, debt, 'report-paid')
    return [
      payUrl ? `Pay ${debt.creditor_name} with UPI: ${payUrl}` : '',
      closeUrl
        ? `Already paid ${debt.creditor_name}? Request close: ${closeUrl}`
        : '',
    ].filter(Boolean)
  })

  return {
    subject,
    text: [
      `Hi ${group.name},`,
      '',
      lineOne,
      '',
      `You have ${group.debts.length} open payment${group.debts.length === 1 ? '' : 's'} totalling ${rupee(total)}:`,
      ...textLines,
      '',
      lineTwo,
      '',
      ...actionLines,
      '',
      'After paying, request to close each karja so the receiver can confirm it.',
      appUrl && !actionLines.length ? `Open Karja Tracker: ${appUrl}` : '',
    ]
      .filter((line, index, lines) => line || lines[index - 1] !== '')
      .join('\n'),
    html: `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f7fcf9;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">You have ${escapeHtml(rupee(total))} in open payments.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7fcf9;">
    <tr><td align="center" style="padding:28px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border:1px solid #dcfce7;border-radius:28px;">
        <tr><td style="padding:28px 32px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:15px;font-weight:700;color:#14532d;">&#8377;&nbsp; Karja Tracker</td></tr>
        <tr><td style="padding:18px 32px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#4d7c5f;">Daily reminder</td></tr>
        <tr><td style="padding:8px 32px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:23px;line-height:31px;font-weight:700;color:#14532d;">Hi ${escapeHtml(group.name)},</td></tr>
        <tr><td style="padding:12px 32px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:17px;line-height:25px;font-weight:650;color:#14532d;">${escapeHtml(lineOne)}</td></tr>
        <tr><td style="padding:16px 32px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:36px;line-height:42px;font-weight:750;color:#b91c1c;">${escapeHtml(rupee(total))}</td></tr>
        <tr><td style="padding:5px 32px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:13px;color:#4d7c5f;">${group.debts.length} open payment${group.debts.length === 1 ? '' : 's'}</td></tr>
        <tr><td style="padding:18px 32px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>${more}</td></tr>
        <tr><td style="padding:20px 32px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:15px;line-height:23px;font-weight:650;color:#14532d;">${escapeHtml(lineTwo)}</td></tr>
        ${actionBlock}
        <tr><td style="padding:12px 32px 28px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:13px;line-height:20px;color:#4d7c5f;">After paying, request to close each karja so the receiver can confirm it.</td></tr>
      </table>
      <p style="margin:16px 0 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:12px;color:#4d7c5f;">Karja Tracker · money between friends</p>
    </td></tr>
  </table>
</body>
</html>`,
    total,
  }
}
