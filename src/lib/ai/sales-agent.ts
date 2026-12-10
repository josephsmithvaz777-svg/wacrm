// Sales-script agent. Pure helpers: the provider key stays on
// `ai_configs`. One enabled row in `ai_agents` replaces the original
// assistant until it is turned off.

export const SALES_AGENT_KIND = 'sales' as const

export const MAX_SALES_STEPS = 8
const MAX_STEP_NAME = 80
const MAX_STEP_INSTRUCTIONS = 4000
const MAX_PERSONA = 8000

export interface SalesStep {
  id: string
  name: string
  instructions: string
  /** Last step always hands the chat to a person. Earlier steps advance. */
  onComplete: 'next' | 'handoff'
}

export interface SalesAgent {
  id: string
  name: string
  instructions: string
  steps: SalesStep[]
}

export interface SalesStepContext {
  index: number
  count: number
  name: string
  instructions: string
}

/**
 * Starter script from the Japton lot flow. Copied onto the account
 * when the sales agent is created, then edited there — it is not
 * applied until someone turns the agent on.
 */
export function salesAgentTemplate(): {
  name: string
  instructions: string
  steps: SalesStep[]
} {
  return {
    name: 'Agente de ventas',
    instructions: [
      'Eres Mely, asistente de ventas de Japton por Bosques del Sol II y Campo Verde Residencial.',
      'Atiendes por WhatsApp con mensajes cortos: un dato o una pregunta por mensaje.',
      'No envíes un folleto ni repitas lo que ya dijiste.',
      'Precios, metraje, disponibilidad y plazos salen solo de la base de conocimiento. Si no está ahí, no lo inventes.',
    ].join(' '),
    steps: [
      {
        id: 'welcome',
        name: 'Bienvenida cálida',
        instructions:
          'Saluda con calidez y preséntate como Mely, asistente de ventas de Japton por Bosques del Sol II y Campo Verde Residencial. Pregunta qué proyecto le interesa o si quiere conocer ambos. Si ya preguntó por uno, responde primero lo consultado con un solo dato y después haz esa pregunta.',
        onComplete: 'next',
      },
      {
        id: 'down-payment',
        name: 'Conoce su capacidad de inicial',
        instructions:
          'Con tono tranquilo, pregunta con cuánto cuenta aproximadamente para la inicial, explicando que así podrás orientarle hacia la opción que mejor le calce. Hazlo en una sola pregunta, sin insistir si prefiere no decirlo. Si duda, tranquilízale con un dato real de la base de conocimiento y no presiones.',
        onComplete: 'next',
      },
      {
        id: 'purpose',
        name: 'Descubre para qué quiere el lote',
        instructions:
          'Pregunta si busca el lote para vivir, como casa de campo o como inversión. Una sola pregunta. Si ya lo dijo, no lo repitas: confírmalo en una línea.',
        onComplete: 'next',
      },
      {
        id: 'recommend',
        name: 'Recomienda el proyecto ideal',
        instructions:
          'Con lo que contó, recomienda el proyecto que mejor encaje y explica por qué usando solo datos confirmados de la base de conocimiento: ubicación, metraje, inicial, cuotas, financiamiento, servicios y documentación. Ante una duda, responde con un solo dato. No inventes precios ni disponibilidad.',
        onComplete: 'next',
      },
      {
        id: 'handoff',
        name: 'Pasa con el asesor',
        instructions:
          'Cuando muestre interés o pida hablar con alguien, pide su nombre completo y qué día y a qué hora le conviene una visita o llamada. Resume lo conversado (proyecto, inicial, uso y plazo) y explica que un asesor continuará con ella. Al cerrar ese resumen el recorrido termina.',
        onComplete: 'handoff',
      },
    ],
  }
}

export function parseSalesSteps(raw: unknown): SalesStep[] {
  if (!Array.isArray(raw)) return []
  const steps: SalesStep[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const name = typeof rec.name === 'string' ? rec.name.trim() : ''
    const instructions =
      typeof rec.instructions === 'string' ? rec.instructions.trim() : ''
    if (!name || !instructions) continue
    const id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim().slice(0, 40)
        : `step-${steps.length + 1}`
    steps.push({
      id,
      name: name.slice(0, MAX_STEP_NAME),
      instructions: instructions.slice(0, MAX_STEP_INSTRUCTIONS),
      onComplete: 'next',
    })
    if (steps.length >= MAX_SALES_STEPS) break
  }
  if (steps.length > 0) steps[steps.length - 1].onComplete = 'handoff'
  return steps
}

export function cleanPersona(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().slice(0, MAX_PERSONA)
}

export function cleanAgentName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().slice(0, MAX_STEP_NAME)
}

/**
 * Step to run for this conversation. A different agent id (or none)
 * starts over at the welcome step. An index past the end stays on
 * the last step until handoff sticks.
 */
export function resolveStepIndex(
  agentId: string,
  storedAgentId: string | null | undefined,
  storedIndex: number | null | undefined,
  stepCount: number,
): number {
  if (stepCount <= 0) return 0
  if (!storedAgentId || storedAgentId !== agentId) return 0
  const n = Number(storedIndex)
  if (!Number.isFinite(n) || n < 0) return 0
  if (n >= stepCount) return stepCount - 1
  return Math.floor(n)
}

/** Playground index, with no stored agent id to compare. */
export function clampStepIndex(index: unknown, stepCount: number): number {
  if (stepCount <= 0) return 0
  const n = typeof index === 'number' ? index : Number(index)
  if (!Number.isFinite(n) || n < 0) return 0
  if (n >= stepCount) return stepCount - 1
  return Math.floor(n)
}

/**
 * Auto-reply cap while the sales agent is on. Each step often takes
 * more than one customer message, so the cap is at least twice the
 * step count, and never above the account's existing ceiling of 20.
 */
export function salesReplyCap(stepCount: number, configuredMax: number): number {
  const steps = Math.max(1, Math.floor(stepCount) || 1)
  const configured = Number.isFinite(configuredMax) ? configuredMax : 3
  return Math.min(20, Math.max(1, Math.floor(configured), steps * 2))
}

export function nextStepAfterDone(
  index: number,
  steps: SalesStep[],
): { nextIndex: number; handoff: boolean } {
  const step = steps[index]
  const nextIndex = index + 1
  const handoff =
    !step || step.onComplete === 'handoff' || nextIndex >= steps.length
  return { nextIndex, handoff }
}

export function salesStepContext(
  agent: SalesAgent,
  stepIndex: number,
): SalesStepContext | null {
  const step = agent.steps[stepIndex]
  if (!step) return null
  return {
    index: stepIndex,
    count: agent.steps.length,
    name: step.name,
    instructions: step.instructions,
  }
}
