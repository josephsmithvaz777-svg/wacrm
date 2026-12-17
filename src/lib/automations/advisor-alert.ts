import type { SupabaseClient } from '@supabase/supabase-js'

import { LEAD_HANDOFF_NAME } from '@/lib/automations/lead-handoff'
import {
  DEFAULT_STAFF_ALERT_TEXT,
  notifyStaffViaWhatsApp,
} from '@/lib/automations/staff-notify'

/**
 * A first-message automation already WhatsApps the advisor. The AI
 * handoff often runs in that same minute, on a thread that was
 * assigned before the bot finished. Skip a second "nuevo lead" ping
 * inside this window. A different phone shared afterwards still goes
 * out — that number was not in the first alert.
 */
export const HANDOFF_ALERT_DEDUPE_MS = 15 * 60 * 1000

export type AdvisorAlertReason = 'handoff' | 'customer_phone'

interface StaffAlertSource {
  automationId: string
  userId: string
  stepId: string
  text: string
  notifyOwner: boolean
  notifyAssigned: boolean
}

/** 8–13 digit sequences, so a year or a short code is not a phone. */
export function phonesInText(text: string): string[] {
  const found: string[] = []
  const re = /\d(?:[\s.-]*\d){7,12}/g
  for (const match of text.matchAll(re)) {
    const digits = match[0].replace(/\D/g, '')
    if (digits.length >= 8 && digits.length <= 13 && !found.includes(digits)) {
      found.push(digits)
    }
  }
  return found
}

/**
 * Phones in the message that are not the WhatsApp chat itself.
 * "Sara Ayay. Teléfono. 973347057" on chat 51973547057 is the lead
 * the advisor still needs; repeating the chat number is not.
 */
export function otherPhonesInMessage(
  messageText: string,
  contactPhone: string | null,
): string[] {
  const contactTail = (contactPhone ?? '').replace(/\D/g, '').slice(-8)
  return phonesInText(messageText).filter((digits) => {
    if (contactTail.length < 8) return true
    return digits.slice(-8) !== contactTail
  })
}

export function logShowsStaffAlert(steps: unknown): boolean {
  if (!Array.isArray(steps)) return false
  return steps.some((step) => {
    if (!step || typeof step !== 'object') return false
    const row = step as { step_type?: unknown; status?: unknown; detail?: unknown }
    return (
      row.step_type === 'notify_staff' &&
      row.status === 'success' &&
      typeof row.detail === 'string' &&
      row.detail.startsWith('notified')
    )
  })
}

export function otherPhonesAlreadyAlerted(
  logs: { steps_executed: unknown }[],
  phones: string[],
): boolean {
  if (!phones.length) return false
  const blob = logs
    .filter((log) => logShowsStaffAlert(log.steps_executed))
    .map((log) => JSON.stringify(log.steps_executed))
    .join('\n')
  if (!blob) return false
  return phones.every((phone) => blob.includes(phone))
}

export function shouldAlertAdvisor(opts: {
  reason: AdvisorAlertReason
  recentlyAlerted: boolean
  otherPhones: string[]
  otherPhonesAlreadySent: boolean
}): boolean {
  if (opts.reason === 'customer_phone') {
    return opts.otherPhones.length > 0 && !opts.otherPhonesAlreadySent
  }
  return !opts.recentlyAlerted
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function sourceFromStep(
  automation: { id?: unknown; user_id?: unknown; name?: unknown },
  step: { id?: unknown; step_config?: unknown },
): StaffAlertSource | null {
  const automationId = typeof automation.id === 'string' ? automation.id : ''
  const userId = typeof automation.user_id === 'string' ? automation.user_id : ''
  const stepId = typeof step.id === 'string' ? step.id : ''
  if (!automationId || !userId || !stepId) return null
  const cfg = asRecord(step.step_config) ?? {}
  const notifyOwner = cfg.notify_owner !== false
  const notifyAssigned = cfg.notify_assigned !== false
  if (!notifyOwner && !notifyAssigned) return null
  const text = typeof cfg.text === 'string' ? cfg.text.trim() : ''
  return {
    automationId,
    userId,
    stepId,
    text: text || DEFAULT_STAFF_ALERT_TEXT,
    notifyOwner,
    notifyAssigned,
  }
}

async function loadStaffAlertSource(
  db: SupabaseClient,
  accountId: string,
): Promise<StaffAlertSource | null> {
  const { data: automations, error } = await db
    .from('automations')
    .select('id, name, user_id')
    .eq('account_id', accountId)
    .eq('is_active', true)
  if (error || !automations?.length) return null

  const ids = automations
    .map((row) => (typeof row.id === 'string' ? row.id : ''))
    .filter(Boolean)
  if (!ids.length) return null

  const { data: steps, error: stepErr } = await db
    .from('automation_steps')
    .select('id, automation_id, step_config')
    .eq('step_type', 'notify_staff')
    .in('automation_id', ids)
  if (stepErr || !steps?.length) return null

  const byId = new Map(
    automations.map((row) => [row.id as string, row]),
  )
  const sources = steps
    .map((step) => {
      const automation = byId.get(step.automation_id as string)
      return automation ? sourceFromStep(automation, step) : null
    })
    .filter((row): row is StaffAlertSource => row !== null)
  if (!sources.length) return null

  const preferred = automations.find((row) => row.name === LEAD_HANDOFF_NAME)
  if (preferred) {
    const match = sources.find((row) => row.automationId === preferred.id)
    if (match) return match
  }
  return sources[0]
}

async function recentAlertLogs(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<{ steps_executed: unknown }[] | null> {
  const since = new Date(Date.now() - HANDOFF_ALERT_DEDUPE_MS).toISOString()
  const { data, error } = await db
    .from('automation_logs')
    .select('steps_executed')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .gte('created_at', since)
    .limit(20)
  if (error) return null
  return data ?? []
}

/**
 * WhatsApp the advisor who already owns the thread.
 *
 * `handoff` runs when the bot stops, including when round-robin
 * assigned the lead on an earlier message and therefore did not
 * fire `conversation_assigned`. `customer_phone` runs when the bot
 * is already paused and the customer sends a number that is not
 * the chat's own WhatsApp (a shared contact, after the bot asked).
 */
export async function alertAssignedAdvisor(
  db: SupabaseClient,
  args: {
    accountId: string
    contactId: string
    conversationId: string
    messageText: string
    reason: AdvisorAlertReason
  },
): Promise<string> {
  const { data: contact } = await db
    .from('contacts')
    .select('phone')
    .eq('id', args.contactId)
    .eq('account_id', args.accountId)
    .maybeSingle()
  const contactPhone = (contact?.phone as string | null | undefined) ?? null
  const otherPhones = otherPhonesInMessage(args.messageText, contactPhone)
  if (args.reason === 'customer_phone' && otherPhones.length === 0) {
    return 'skipped: no extra phone'
  }

  const source = await loadStaffAlertSource(db, args.accountId)
  if (!source) return 'skipped: no active staff alert'

  const logs = await recentAlertLogs(db, args.accountId, args.contactId)
  const recentlyAlerted =
    logs?.some((log) => logShowsStaffAlert(log.steps_executed)) ?? false
  const otherPhonesAlreadySent = otherPhonesAlreadyAlerted(logs ?? [], otherPhones)
  if (
    !shouldAlertAdvisor({
      reason: args.reason,
      recentlyAlerted,
      otherPhones,
      otherPhonesAlreadySent,
    })
  ) {
    if (args.reason === 'customer_phone') return 'skipped: phone already alerted'
    return 'skipped: advisor already alerted'
  }

  const result = await notifyStaffViaWhatsApp({
    db,
    accountId: args.accountId,
    contactId: args.contactId,
    conversationId: args.conversationId,
    notifyOwner: source.notifyOwner,
    notifyAssigned: source.notifyAssigned,
    textTemplate: source.text,
    messageText: args.messageText,
  })

  if (result.startsWith('notified')) {
    const phones = phonesInText(args.messageText)
    const detail = phones.length
      ? `${result} phones:${phones.join(',')}`
      : result
    const { error: logErr } = await db.from('automation_logs').insert({
      automation_id: source.automationId,
      account_id: args.accountId,
      user_id: source.userId,
      contact_id: args.contactId,
      trigger_event: args.reason === 'handoff' ? 'ai_handoff' : 'customer_phone',
      steps_executed: [
        {
          step_id: source.stepId,
          step_type: 'notify_staff',
          status: 'success',
          detail,
        },
      ],
      status: 'success',
    })
    if (logErr) {
      console.error('[advisor-alert] log insert failed:', logErr)
    }
  }

  return result
}
