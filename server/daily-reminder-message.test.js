import test from 'node:test'
import assert from 'node:assert/strict'
import {
  alreadyRemindedToday,
  groupCandidates,
  REMINDER_APP_URL,
  reminderEmail,
} from '../supabase/functions/daily-debt-reminder/reminder-message.ts'

const groupId = '22222222-2222-4222-8222-222222222222'
const rows = [
  {
    debt_id: '11111111-1111-4111-8111-111111111111',
    group_id: groupId,
    debtor_id: '33333333-3333-4333-8333-333333333333',
    debtor_name: 'Ujjwal',
    debtor_email: 'Ujjwal@Example.com\n',
    creditor_name: 'Rahul <script>',
    has_payee_upi: true,
    amount: '4200',
    note: 'Trip & tickets',
    created_at: '2026-10-23T00:00:00Z',
  },
  {
    debt_id: '44444444-4444-4444-8444-444444444444',
    group_id: groupId,
    debtor_id: '33333333-3333-4333-8333-333333333333',
    debtor_name: 'Ujjwal',
    debtor_email: 'Ujjwal@Example.com\n',
    creditor_name: 'Priya',
    has_payee_upi: false,
    amount: '4312.35',
    note: null,
    created_at: '2026-10-23T00:00:00Z',
  },
]

test('reminder offers UPI only for configured receiver and closure for each debt', () => {
  const [group] = groupCandidates(rows)
  assert.equal(group.email, 'ujjwal@example.com')
  const message = reminderEmail(group, REMINDER_APP_URL, '2026-10-23', 1)

  assert.equal(REMINDER_APP_URL, 'https://dashboard.karja-tracker.com')
  assert.match(message.subject, /₹8,512\.35/)
  assert.equal((message.html.match(/Pay with UPI →/g) ?? []).length, 1)
  assert.equal(
    (message.html.match(/Already paid\? Request close →/g) ?? []).length,
    2,
  )
  assert.match(
    message.html,
    /https:\/\/dashboard\.karja-tracker\.com\/pay-debt\/22222222-2222-4222-8222-222222222222\/11111111-1111-4111-8111-111111111111#pay/,
  )
  assert.match(
    message.html,
    /pay-debt\/22222222-2222-4222-8222-222222222222\/44444444-4444-4444-8444-444444444444#report-paid/,
  )
  assert.doesNotMatch(message.html, /<script>/)
  assert.match(message.html, /Rahul &lt;script&gt;/)
  assert.match(message.html, /Trip &amp; tickets/)
  assert.match(message.text, /Pay Rahul <script> with UPI:/)
  assert.doesNotMatch(message.text, /Pay Priya with UPI:/)
})

test('copy is stable for retries and can change the next day', () => {
  const [group] = groupCandidates(rows)
  const first = reminderEmail(
    group,
    'https://dashboard.example',
    '2026-10-23',
    1,
  )
  const retry = reminderEmail(
    group,
    'https://dashboard.example',
    '2026-10-23',
    1,
  )
  const tomorrow = reminderEmail(
    group,
    'https://dashboard.example',
    '2026-10-24',
    1,
  )

  assert.equal(first.text, retry.text)
  assert.notEqual(first.text, tomorrow.text)
})

test('a sent reminder in either historical slot blocks another send that day', () => {
  assert.equal(alreadyRemindedToday([{ status: 'sent', reminder_slot: 1 }]), true)
  assert.equal(alreadyRemindedToday([{ status: 'sent', reminder_slot: 2 }]), true)
  assert.equal(alreadyRemindedToday([{ status: 'failed', reminder_slot: 2 }]), false)
})
