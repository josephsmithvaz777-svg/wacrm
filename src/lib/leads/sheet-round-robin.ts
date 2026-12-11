/**
 * Round-robin assignment for Google Sheet leads that do NOT also arrive
 * through WhatsApp (TikTok and "other" sources).
 *
 * Meta Instant Form leads are followed by the customer's
 * "Completé el formulario" WhatsApp message, and that inbound message is
 * what round-robins and alerts the advisor. Assigning Meta leads at
 * import time as well handed the same person to the next advisor, so
 * Meta sources keep the old behavior and are never assigned here.
 *
 * TikTok leads have no such WhatsApp message, so without this they stay
 * unassigned forever.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

import { runAutomationsForTrigger } from '@/lib/automations/engine';
import { claimRoundRobinAssignment } from '@/lib/assignments/round-robin';

export interface SheetRoundRobinSource {
  id: string;
  account_id: string;
  lead_source: 'meta' | 'tiktok' | 'other';
  assign_round_robin: boolean;
}

/** Only non-Meta sources with the source's round-robin switch on. */
export function shouldRoundRobinSheetLead(
  source: Pick<SheetRoundRobinSource, 'lead_source' | 'assign_round_robin'>,
): boolean {
  if (!source.assign_round_robin) return false;
  return source.lead_source === 'tiktok' || source.lead_source === 'other';
}

/**
 * Assign the lead's conversation through the same claim used by the
 * WhatsApp inbound paths (keeps an advisor already on the conversation
 * or contact, skips staff phones, respects accounts.round_robin_enabled
 * and advances accounts.round_robin_last_user_id).
 *
 * When this call is the one that assigned the thread, fire the
 * `conversation_assigned` automations ("Aviso al asesor al asignar")
 * so the advisor gets the usual WhatsApp alert. The in-app notification
 * is created by the DB trigger on conversations.assigned_agent_id.
 *
 * Returns the advisor on the conversation afterwards, or null.
 */
export async function assignSheetLeadRoundRobin(
  db: SupabaseClient,
  opts: {
    accountId: string;
    contactId: string;
    conversationId: string;
    messageText?: string | null;
  },
): Promise<string | null> {
  try {
    const claim = await claimRoundRobinAssignment(db, {
      accountId: opts.accountId,
      contactId: opts.contactId,
      conversationId: opts.conversationId,
    });
    if (claim.claimed && claim.agentId) {
      await runAutomationsForTrigger({
        accountId: opts.accountId,
        triggerType: 'conversation_assigned',
        contactId: opts.contactId,
        context: {
          conversation_id: opts.conversationId,
          agent_id: claim.agentId,
          message_text: opts.messageText ?? 'Lead de formulario',
        },
      });
    }
    return claim.agentId;
  } catch (err) {
    console.warn('[sheet-leads] round-robin assign failed:', err);
    return null;
  }
}

/**
 * Leads imported before this feature (or while nobody was eligible)
 * stay unassigned. On each sync of a non-Meta source, assign imported
 * leads whose conversation and contact still have no advisor and whose
 * import row was never assigned (assigned_to null). Once assigned, the
 * import row records the advisor, so a lead an advisor later releases
 * is not re-assigned automatically.
 */
export async function assignPendingSheetLeads(
  db: SupabaseClient,
  source: SheetRoundRobinSource,
): Promise<number> {
  if (!shouldRoundRobinSheetLead(source)) return 0;

  const { data, error } = await db
    .from('google_sheet_lead_imports')
    .select('id, contact_id, conversation_id')
    .eq('source_id', source.id)
    .is('assigned_to', null)
    .not('contact_id', 'is', null)
    .limit(50);
  if (error) {
    console.warn('[sheet-leads] pending assignment list failed:', error);
    return 0;
  }

  let assigned = 0;
  for (const row of (data ?? []) as {
    id: string;
    contact_id: string;
    conversation_id: string | null;
  }[]) {
    let conversationId = row.conversation_id;
    if (!conversationId) {
      const { data: conv } = await db
        .from('conversations')
        .select('id')
        .eq('account_id', source.account_id)
        .eq('contact_id', row.contact_id)
        .maybeSingle();
      conversationId = (conv?.id as string | undefined) ?? null;
    }
    if (!conversationId) continue;

    const [{ data: conv }, { data: contact }] = await Promise.all([
      db
        .from('conversations')
        .select('assigned_agent_id')
        .eq('id', conversationId)
        .maybeSingle(),
      db
        .from('contacts')
        .select('assigned_to')
        .eq('id', row.contact_id)
        .maybeSingle(),
    ]);
    // Someone already owns it (manual assign, WhatsApp inbound): leave it.
    if (conv?.assigned_agent_id || contact?.assigned_to) continue;

    const agentId = await assignSheetLeadRoundRobin(db, {
      accountId: source.account_id,
      contactId: row.contact_id,
      conversationId,
    });
    if (!agentId) continue;

    await db
      .from('google_sheet_lead_imports')
      .update({ assigned_to: agentId })
      .eq('id', row.id);
    await assignOpenDealIfUnassigned(db, source.account_id, row.contact_id, agentId);
    assigned++;
  }
  return assigned;
}

/** deals.assigned_to stores profiles.id, while assignees are user ids. */
async function assignOpenDealIfUnassigned(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  agentUserId: string,
): Promise<void> {
  const { data: profile } = await db
    .from('profiles')
    .select('id')
    .eq('account_id', accountId)
    .eq('user_id', agentUserId)
    .maybeSingle();
  const profileId = (profile?.id as string | undefined) ?? null;
  if (!profileId) return;
  const { error } = await db
    .from('deals')
    .update({ assigned_to: profileId, updated_at: new Date().toISOString() })
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('status', 'open')
    .is('assigned_to', null);
  if (error) {
    console.warn('[sheet-leads] deal assign failed:', error);
  }
}
