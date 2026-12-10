import { describe, expect, it } from 'vitest'
import { buildSystemPrompt, STEP_DONE_SENTINEL } from './defaults'
import {
  clampStepIndex,
  nextStepAfterDone,
  parseSalesSteps,
  resolveStepIndex,
  salesAgentTemplate,
  salesReplyCap,
  salesStepContext,
} from './sales-agent'

describe('parseSalesSteps', () => {
  it('drops empty rows and marks only the last step as a handoff', () => {
    const steps = parseSalesSteps([
      { id: 'a', name: '  Hola  ', instructions: 'Saluda' },
      { name: '', instructions: 'skip' },
      { name: 'Cierre', instructions: 'Pide el nombre' },
    ])
    expect(steps.map((s) => s.onComplete)).toEqual(['next', 'handoff'])
    expect(steps[0].name).toBe('Hola')
    expect(steps[1].id).toBe('step-2')
  })
})

describe('resolveStepIndex', () => {
  it('restarts when the stored agent is a different profile', () => {
    expect(resolveStepIndex('agent-b', 'agent-a', 3, 5)).toBe(0)
    expect(resolveStepIndex('agent-a', 'agent-a', 3, 5)).toBe(3)
    expect(resolveStepIndex('agent-a', 'agent-a', 9, 5)).toBe(4)
  })

  it('clamps a playground index', () => {
    expect(clampStepIndex('2', 5)).toBe(2)
    expect(clampStepIndex(-1, 5)).toBe(0)
    expect(clampStepIndex(undefined, 5)).toBe(0)
  })
})

describe('salesReplyCap', () => {
  it('gives a multi-step script room past the assistant default of 3', () => {
    expect(salesReplyCap(5, 3)).toBe(10)
    expect(salesReplyCap(2, 8)).toBe(8)
    expect(salesReplyCap(20, 3)).toBe(20)
  })
})

describe('nextStepAfterDone', () => {
  const steps = salesAgentTemplate().steps

  it('advances until the closing step, which hands off', () => {
    expect(nextStepAfterDone(0, steps)).toEqual({ nextIndex: 1, handoff: false })
    expect(nextStepAfterDone(steps.length - 1, steps).handoff).toBe(true)
  })
})

describe('sales step prompt', () => {
  it('includes only the current step and the done marker', () => {
    const agent = {
      id: 'a',
      name: 'Agente de ventas',
      instructions: 'Eres Mely.',
      steps: salesAgentTemplate().steps,
    }
    const step = salesStepContext(agent, 1)
    const prompt = buildSystemPrompt({
      userPrompt: agent.instructions,
      mode: 'auto_reply',
      salesStep: step,
    })
    expect(prompt).toContain('Eres Mely.')
    expect(prompt).toContain('Conoce su capacidad de inicial')
    expect(prompt).toContain(STEP_DONE_SENTINEL)
    expect(prompt).not.toContain('Recomienda el proyecto ideal')
  })
})
