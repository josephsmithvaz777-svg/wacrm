import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { generateReply } from '@/lib/ai/generate'
import { buildSystemPrompt } from '@/lib/ai/defaults'
import { latestUserMessage } from '@/lib/ai/query'
import { listAiMediaAssets } from '@/lib/ai/media-assets'
import { loadActiveAgent } from '@/lib/ai/active-agent'
import {
  clampStepIndex,
  nextStepAfterDone,
  salesStepContext,
} from '@/lib/ai/sales-agent'
import { AiError, type ChatMessage } from '@/lib/ai/types'

// Keep the tested transcript bounded, mirroring the live context window.
const MAX_TURNS = 20

/**
 * POST /api/ai/playground  (agent+)
 *
 * Test-chat with the account's agent WITHOUT touching WhatsApp. Runs the
 * exact same path the auto-reply bot uses — knowledge-base retrieval +
 * `auto_reply` system prompt + the configured provider — so what you see
 * here is what a real customer would get. Reads the config even when the
 * master switch is off (requireActive:false) so you can try it before
 * going live. Stateless: the client sends the running transcript each turn.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const limit = checkRateLimit(`ai-playground:${userId}`, RATE_LIMITS.aiDraft)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const rawMessages = Array.isArray(body?.messages) ? body.messages : null
    if (!rawMessages) {
      return NextResponse.json({ error: 'messages is required' }, { status: 400 })
    }

    const messages: ChatMessage[] = rawMessages
      .filter(
        (m: unknown): m is ChatMessage =>
          !!m &&
          typeof m === 'object' &&
          ((m as ChatMessage).role === 'user' ||
            (m as ChatMessage).role === 'assistant') &&
          typeof (m as ChatMessage).content === 'string' &&
          (m as ChatMessage).content.trim().length > 0,
      )
      .slice(-MAX_TURNS)

    if (messages.length === 0) {
      return NextResponse.json(
        { error: 'Send a message to test the agent.' },
        { status: 400 },
      )
    }

    const config = await loadAiConfig(supabase, accountId, {
      requireActive: false,
    }).catch((err) => {
      console.error('[ai/playground] loadAiConfig error:', err)
      throw new AiError('Stored API key could not be decrypted.', {
        code: 'key_decrypt_failed',
        status: 400,
      })
    })
    if (!config) {
      return NextResponse.json(
        {
          error: 'No agent configured yet. Add your provider key in Setup.',
          code: 'ai_not_configured',
        },
        { status: 400 },
      )
    }

    const knowledge = await retrieveKnowledge(
      supabase,
      accountId,
      config,
      latestUserMessage(messages),
    )
    const mediaAssets = await listAiMediaAssets(supabase, accountId)
    const salesAgent = await loadActiveAgent(supabase, accountId)
    const stepIndex = salesAgent
      ? clampStepIndex(body.step_index, salesAgent.steps.length)
      : 0
    const salesStep = salesAgent ? salesStepContext(salesAgent, stepIndex) : null
    const systemPrompt = buildSystemPrompt({
      userPrompt: salesAgent
        ? salesAgent.instructions || config.systemPrompt
        : config.systemPrompt,
      mode: 'auto_reply',
      knowledge,
      mediaAssets,
      salesStep,
    })

    const { text, handoff, stepDone, mediaAssetId } = await generateReply({
      config,
      systemPrompt,
      messages,
    })
    const outcome =
      salesAgent && stepDone ? nextStepAfterDone(stepIndex, salesAgent.steps) : null
    const asset = mediaAssetId
      ? mediaAssets.find((a) => a.id === mediaAssetId)
      : undefined
    return NextResponse.json({
      reply: text,
      handoff: handoff || Boolean(outcome?.handoff),
      journey_done: Boolean(outcome?.handoff),
      next_step_index: outcome
        ? Math.min(outcome.nextIndex, salesAgent!.steps.length - 1)
        : stepIndex,
      step_name: salesStep?.name ?? null,
      media: asset
        ? { title: asset.title, kind: asset.kind }
        : null,
    })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      )
    }
    return toErrorResponse(err)
  }
}
