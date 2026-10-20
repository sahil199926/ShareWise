import assert from 'node:assert/strict'
import test from 'node:test'
import { previewNotifyHtml } from './notify.js'
import { handleNotifyExpenseRequest } from './notify-expense.js'
import { buildUpiPaymentRequest, buildUpiPaymentUrl } from '../src/lib/upi.ts'

const debt = {
  id: '11111111-1111-4111-8111-111111111111',
  groupId: '22222222-2222-4222-8222-222222222222',
  debtorName: 'Payer',
  debtorEmail: 'payer@example.com',
  creditorName: 'Receiver',
  creditorEmail: 'receiver@example.com',
  amount: 900,
  note: 'Dinner',
}

const paymentUrl = `https://dashboard.example/pay-debt/${debt.groupId}/${debt.id}`

test('new-debt mail links the payer to the payment page', () => {
  const [payer, receiver] = previewNotifyHtml(
    'debt_created',
    debt,
    'https://dashboard.example',
  )
  assert.equal(payer.to, debt.debtorEmail)
  assert.match(payer.text, new RegExp(paymentUrl))
  assert.ok(payer.html.includes(`href="${paymentUrl}"`))
  assert.ok(payer.html.includes('Pay or make payment done'))
  assert.ok(!payer.html.includes('Or open this link:'))
  assert.equal(payer.html.split(paymentUrl).length - 1, 1)
  assert.equal(receiver.to, debt.creditorEmail)
  assert.ok(!receiver.html.includes(paymentUrl))
})

test('new-expense mail links each debt to its own payment page', async () => {
  const previousFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body))
    return { ok: true }
  }
  try {
    const result = await handleNotifyExpenseRequest(
      {
        appUrl: 'https://dashboard.example',
        expense: {
          note: 'Dinner',
          expenseDate: '2026-10-20',
          totalAmount: 900,
        },
        debts: [debt],
      },
      { RESEND_API_KEY: 're_test', MAIL_FROM: 'notify@example.com' },
    )
    assert.equal(result.status, 200)
    assert.equal(requests.length, 1)
    assert.ok(requests[0].html.includes(`href="${paymentUrl}"`))
    assert.ok(requests[0].html.includes('Pay or make payment done'))
    assert.ok(requests[0].text.includes(paymentUrl))
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('UPI link carries receiver, name and exact amount', () => {
  const qrRequest = buildUpiPaymentRequest(
    ' Receiver@YBL ',
    'Receiver Name',
    900,
    debt.id,
  )
  assert.match(qrRequest, /^upi:\/\/pay\?/)
  const qrParams = new URLSearchParams(qrRequest.split('?')[1])
  assert.equal(qrParams.get('pa'), 'receiver@ybl')
  assert.equal(qrParams.get('pn'), 'Receiver Name')
  assert.equal(qrParams.get('am'), '900.00')
  assert.equal(qrParams.get('cu'), 'INR')
  const link = buildUpiPaymentUrl(
    'phonepe',
    'android',
    ' Receiver@YBL ',
    'Receiver Name',
    900,
    debt.id,
  )
  assert.match(link, /^intent:\/\/pay\?/)
  assert.match(link, /package=com\.phonepe\.app/)
  const params = new URLSearchParams(link.split('?')[1].split('#')[0])
  assert.equal(params.get('pa'), 'receiver@ybl')
  assert.equal(params.get('pn'), 'Receiver Name')
  assert.equal(params.get('am'), '900.00')
  assert.equal(params.get('cu'), 'INR')
  assert.match(
    buildUpiPaymentUrl('any', 'android', 'aa@upi', 'A', 1, debt.id),
    /^upi:\/\/pay\?/,
  )
  assert.match(
    buildUpiPaymentUrl('google-pay', 'ios', 'aa@upi', 'A', 1, debt.id),
    /^gpay:\/\/upi\/pay\?/,
  )
  const iosPhonePe = buildUpiPaymentUrl(
    'phonepe',
    'ios',
    'aa@upi',
    'A',
    1,
    debt.id,
  )
  assert.match(iosPhonePe, /^ppe:\/\/pay\?/)
  assert.equal(new URLSearchParams(iosPhonePe.split('?')[1]).get('am'), '1.00')
})
