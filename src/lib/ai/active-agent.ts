import type { SupabaseClient } from '@supabase/supabase-js'
import { parseSalesSteps, type SalesAgent } from './sales-agent'

/**
 * The enabled sales profile, or null when the original assistant
 * should reply. A missing table (migration not applied yet) or a
 * profile with no usable steps degrades to the assistant — auto-reply
 * must keep working.
 */
export async function loadActiveAgent(
  db: SupabaseClient,
  accountId: string,
): Promise<SalesAgent | null> {
  const { data, error } = await db
    .from('ai_agents')
    .select('id, name, instructions, steps, enabled, kind')
    .eq('account_id', accountId)
    .eq('enabled', true)
    .maybeSingle()

  if (error) {
    if (!isMissingAgentsRelation(error)) {
      console.error('[ai agents] load active agent failed:', error)
    }
    return null
  }
  if (!data || data.kind !== 'sales' || data.enabled !== true) return null

  const steps = parseSalesSteps(data.steps)
  if (steps.length === 0) return null

  return {
    id: String(data.id),
    name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : 'Agente de ventas',
    instructions: typeof data.instructions === 'string' ? data.instructions : '',
    steps,
  }
}

export function isMissingAgentsRelation(error: {
  message?: string
  code?: string
} | null): boolean {
  if (!error) return false
  const msg = `${error.code ?? ''} ${error.message ?? ''}`.toLowerCase()
  return (
    msg.includes('ai_agents') ||
    msg.includes('pgrst205') ||
    msg.includes('42p01') ||
    msg.includes('schema cache')
  )
}

export function isMissingSalesStepColumn(error: {
  message?: string
  code?: string
} | null): boolean {
  if (!error) return false
  const msg = `${error.code ?? ''} ${error.message ?? ''}`.toLowerCase()
  return msg.includes('ai_step_index') || msg.includes('ai_agent_id')
}
