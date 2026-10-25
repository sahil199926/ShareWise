import { withSupabase } from 'npm:@supabase/server@^1'
import {
  groupCandidates,
  REMINDER_APP_URL,
  reminderEmail,
  type Candidate,
} from './reminder-message.ts'

const dateInTimeZone = (date: Date, timeZone: string) => {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? ''

  return `${read('year')}-${read('month')}-${read('day')}`
}

const reminderSlotInTimeZone = (date: Date, timeZone: string) => {
  const hour = Number(
    new Intl.DateTimeFormat('en', {
      timeZone,
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(date),
  )

  return hour < 15 ? 1 : 2
}

const sendWithResend = async (
  apiKey: string,
  from: string,
  to: string,
  message: { subject: string; text: string; html: string },
  idempotencyKey: string,
) => {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({ from, to: [to], ...message }),
  })
  const payload = (await response.json().catch(() => ({}))) as {
    id?: string
    message?: string
  }

  if (!response.ok || !payload.id) {
    throw new Error(
      payload.message || `Resend returned HTTP ${response.status}`,
    )
  }

  return payload.id
}

export default {
  fetch: withSupabase({ auth: 'secret' }, async (request, ctx) => {
    if (request.method !== 'POST') {
      return Response.json({ error: 'Method not allowed' }, { status: 405 })
    }

    const resendApiKey = Deno.env.get('RESEND_API_KEY')?.trim() ?? ''
    const mailFromValue = Deno.env.get('MAIL_FROM')?.trim() ?? ''
    const timeZone =
      Deno.env.get('REMINDER_TIME_ZONE')?.trim() || 'Asia/Kolkata'

    if (!resendApiKey || !mailFromValue) {
      return Response.json(
        { error: 'RESEND_API_KEY and MAIL_FROM must be configured.' },
        { status: 503 },
      )
    }

    const mailFrom = mailFromValue.includes('<')
      ? mailFromValue
      : `Karja Tracker <${mailFromValue}>`
    const currentTime = new Date()
    const reminderDate = dateInTimeZone(currentTime, timeZone)
    const reminderSlot = reminderSlotInTimeZone(currentTime, timeZone)
    const { data, error } = await ctx.supabaseAdmin.rpc(
      'daily_reminder_candidates',
    )

    if (error) {
      return Response.json({ error: error.message }, { status: 500 })
    }

    const groups = groupCandidates((data ?? []) as Candidate[])
    let sent = 0
    let skipped = 0
    let failed = 0

    for (const group of groups) {
      const { data: previous, error: previousError } = await ctx.supabaseAdmin
        .from('daily_reminder_deliveries')
        .select('status, attempt_count')
        .eq('user_id', group.userId)
        .eq('reminder_date', reminderDate)
        .eq('reminder_slot', reminderSlot)
        .maybeSingle()

      if (previousError) {
        failed += 1
        continue
      }

      if (previous?.status === 'sent') {
        skipped += 1
        continue
      }

      const message = reminderEmail(
        group,
        REMINDER_APP_URL,
        reminderDate,
        reminderSlot,
      )
      const attemptCount = Number(previous?.attempt_count ?? 0) + 1
      const { error: claimError } = await ctx.supabaseAdmin
        .from('daily_reminder_deliveries')
        .upsert(
          {
            user_id: group.userId,
            reminder_date: reminderDate,
            reminder_slot: reminderSlot,
            status: 'sending',
            debt_count: group.debts.length,
            total_amount: message.total,
            provider_email_id: null,
            error_message: null,
            attempt_count: attemptCount,
            sent_at: null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'user_id,reminder_date,reminder_slot' },
        )

      if (claimError) {
        failed += 1
        continue
      }

      try {
        const providerEmailId = await sendWithResend(
          resendApiKey,
          mailFrom,
          group.email,
          message,
          `daily-debt-reminder/${reminderDate}/${reminderSlot}/${group.userId}`,
        )

        await ctx.supabaseAdmin
          .from('daily_reminder_deliveries')
          .update({
            status: 'sent',
            provider_email_id: providerEmailId,
            sent_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('user_id', group.userId)
          .eq('reminder_date', reminderDate)
          .eq('reminder_slot', reminderSlot)
        sent += 1
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        await ctx.supabaseAdmin
          .from('daily_reminder_deliveries')
          .update({
            status: 'failed',
            error_message: message.slice(0, 500),
            updated_at: new Date().toISOString(),
          })
          .eq('user_id', group.userId)
          .eq('reminder_date', reminderDate)
          .eq('reminder_slot', reminderSlot)
        failed += 1
      }
    }

    return Response.json(
      {
        date: reminderDate,
        slot: reminderSlot,
        recipients: groups.length,
        sent,
        skipped,
        failed,
      },
      { status: failed ? 207 : 200 },
    )
  }),
}
