import { NextResponse } from 'next/server'
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import {
  cleanAgentName,
  cleanPersona,
  parseSalesSteps,
  salesAgentTemplate,
  type SalesStep,
} from '@/lib/ai/sales-agent'

function bad(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

interface AgentRow {
  id: string
  name: string
  kind: string
  enabled: boolean
  instructions: string
  steps: unknown
}

function toClient(row: AgentRow) {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    enabled: row.enabled,
    instructions: row.instructions ?? '',
    steps: parseSalesSteps(row.steps),
  }
}

const AGENT_COLUMNS = 'id, name, kind, enabled, instructions, steps'

/**
 * GET /api/ai/agents
 *
 * Any member can see which profile is replying. The original assistant
 * is active when no sales row is enabled — it has no row of its own.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('ai_agents')
      .select(AGENT_COLUMNS)
      .eq('account_id', accountId)
      .eq('kind', 'sales')
      .maybeSingle()

    if (error) {
      console.error('[ai/agents GET]', error)
      return NextResponse.json({ error: 'Failed to load agents' }, { status: 500 })
    }

    const sales = data ? toClient(data as AgentRow) : null
    return NextResponse.json({
      assistant_active: !sales?.enabled,
      sales,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/ai/agents  (admin+)
 *
 * Create the sales profile from the starter script. Idempotent: a
 * second call returns the row that is already there.
 */
export async function POST() {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-agents:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { data: existing, error: existingErr } = await supabase
      .from('ai_agents')
      .select(AGENT_COLUMNS)
      .eq('account_id', accountId)
      .eq('kind', 'sales')
      .maybeSingle()
    if (existingErr) {
      console.error('[ai/agents POST] lookup', existingErr)
      return NextResponse.json({ error: 'Failed to load agents' }, { status: 500 })
    }
    if (existing) {
      return NextResponse.json({ sales: toClient(existing as AgentRow), created: false })
    }

    const template = salesAgentTemplate()
    const { data, error } = await supabase
      .from('ai_agents')
      .insert({
        account_id: accountId,
        created_by: userId,
        name: template.name,
        kind: 'sales',
        enabled: false,
        instructions: template.instructions,
        steps: template.steps,
      })
      .select(AGENT_COLUMNS)
      .single()
    if (error || !data) {
      console.error('[ai/agents POST] insert', error)
      return NextResponse.json({ error: 'Failed to create the sales agent' }, { status: 500 })
    }
    return NextResponse.json({ sales: toClient(data as AgentRow), created: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * PATCH /api/ai/agents  (admin+)
 *
 * Body: { id, enabled?, name?, instructions?, steps? }
 * `enabled: true` turns this profile on and the assistant off.
 * `enabled: false` turns it off so the assistant replies again.
 */
export async function PATCH(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-agents:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return bad('Invalid request body')
    const id = typeof body.id === 'string' ? body.id : ''
    if (!id) return bad('id is required')

    const patch: { name?: string; instructions?: string; steps?: SalesStep[] } = {}
    if ('name' in body) {
      const name = cleanAgentName(body.name)
      if (!name) return bad('name is required')
      patch.name = name
    }
    if ('instructions' in body) patch.instructions = cleanPersona(body.instructions)
    if ('steps' in body) {
      const steps = parseSalesSteps(body.steps)
      if (steps.length === 0) return bad('Add at least one step with a name and instructions')
      patch.steps = steps
    }

    if (Object.keys(patch).length > 0) {
      const { error } = await supabase
        .from('ai_agents')
        .update(patch)
        .eq('id', id)
        .eq('account_id', accountId)
        .eq('kind', 'sales')
      if (error) {
        console.error('[ai/agents PATCH] update', error)
        return NextResponse.json({ error: 'Failed to save the agent' }, { status: 500 })
      }
    }

    if (body.enabled === true || body.enabled === false) {
      const { error } = await supabase.rpc('set_active_ai_agent', {
        p_account_id: accountId,
        p_agent_id: body.enabled ? id : null,
      })
      if (error) {
        console.error('[ai/agents PATCH] activate', error)
        return NextResponse.json({ error: 'Failed to switch the active agent' }, { status: 500 })
      }
    }

    const { data, error } = await supabase
      .from('ai_agents')
      .select(AGENT_COLUMNS)
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (error || !data) {
      return NextResponse.json({ error: 'Agent not found' }, { status: 404 })
    }
    const sales = toClient(data as AgentRow)
    return NextResponse.json({
      assistant_active: !sales.enabled,
      sales,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** DELETE /api/ai/agents  (admin+) — body: { id }. The assistant takes over. */
export async function DELETE(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-agents:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const id = body && typeof body.id === 'string' ? body.id : ''
    if (!id) return bad('id is required')

    const { error } = await supabase
      .from('ai_agents')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId)
    if (error) {
      console.error('[ai/agents DELETE]', error)
      return NextResponse.json({ error: 'Failed to delete the agent' }, { status: 500 })
    }
    return NextResponse.json({ assistant_active: true, sales: null })
  } catch (err) {
    return toErrorResponse(err)
  }
}
