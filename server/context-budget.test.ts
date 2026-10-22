// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { Run, Stage, StageRun } from '../src/types.js'
import { clipText, CONTEXT_INPUTS, estimateTokens, fitSections } from './context-budget.js'
import { composeStageContext } from './run-logic.js'

const stageRun = (stage: Stage, output: string): StageRun => ({
  stage,
  agentId: stage,
  status: 'passed',
  sessionId: null,
  startedAt: null,
  endedAt: null,
  output,
  diff: '',
  denials: [],
  commands: [],
  flags: [],
  autoReviews: [],
  review: null,
  error: null,
})

const run = (outputs: Partial<Record<Stage, string>>, task = 'Fix the discount total'): Run =>
  ({
    id: 'run_1',
    task,
    repairs: [],
    attempts: [],
    stages: (['research', 'plan', 'implement', 'execute', 'verify'] as Stage[]).map((stage) =>
      stageRun(stage, outputs[stage] ?? ''),
    ),
  }) as unknown as Run

describe('clipText', () => {
  it('keeps the start and the end and says how much was omitted', () => {
    const clipped = clipText('a'.repeat(100) + 'b'.repeat(100), 50)
    expect(clipped.startsWith('a'.repeat(35))).toBe(true)
    expect(clipped.endsWith('b'.repeat(15))).toBe(true)
    expect(clipped).toContain('150 characters omitted')
  })

  it('leaves short text alone', () => {
    expect(clipText('short', 50)).toBe('short')
  })
})

describe('stage inputs', () => {
  it('sends Research nothing from earlier stages, and Plan the research in full', () => {
    expect(CONTEXT_INPUTS.research).toEqual([])
    const { prompt } = composeStageContext(run({ research: 'RESEARCH FACTS' }), 'plan', 2)
    expect(prompt).toContain('RESEARCH FACTS')
    expect(prompt).not.toContain('(digest)')
  })

  it('keeps the plan in full for Implement and the research only as a short digest', () => {
    const long = 'r'.repeat(10_000)
    const { prompt } = composeStageContext(run({ research: long, plan: 'THE PLAN' }), 'implement', 2)
    expect(prompt).toContain('THE PLAN')
    expect(prompt).toContain('Research output (digest)')
    expect(prompt.length).toBeLessThan(5_000)
  })

  it('does not hand Verify the research report', () => {
    const { prompt } = composeStageContext(
      run({ research: 'RESEARCH FACTS', plan: 'THE PLAN', execute: 'ran npm test' }),
      'verify',
      2,
    )
    expect(prompt).not.toContain('RESEARCH FACTS')
    expect(prompt).toContain('THE PLAN')
    expect(prompt).toContain('ran npm test')
  })

  it('skips stages the run was not given', () => {
    const only = run({ research: 'FACTS' })
    only.stages = only.stages.filter((entry) => entry.stage === 'research')
    expect(composeStageContext(only, 'research', 2).prompt).not.toContain('Plan output')
  })
})

describe('fitSections', () => {
  it('never clips core sections, however small the budget', () => {
    const task = 't'.repeat(5_000)
    const { text } = fitSections(
      [
        { name: 'task', text: task, core: true },
        { name: 'x', text: 'x'.repeat(20_000), cap: 16_000 },
      ],
      6_000,
    )
    expect(text).toContain(task)
    expect(text.length).toBeLessThan(9_000)
  })

  it('shrinks the largest optional section first and reports what it clipped', () => {
    const { stats } = fitSections(
      [
        { name: 'task', text: 'task', core: true },
        { name: 'big', text: 'b'.repeat(15_000), cap: 16_000 },
        { name: 'small', text: 's'.repeat(3_000), cap: 16_000 },
      ],
      10_000,
    )
    expect(stats.sections.find((section) => section.name === 'big')?.clipped).toBe(true)
    expect(stats.sections.find((section) => section.name === 'small')?.clipped).toBe(false)
    expect(stats.chars).toBeLessThanOrEqual(10_500)
  })

  it('estimates tokens from characters', () => {
    expect(estimateTokens(4_001)).toBe(1001)
  })
})

describe('a repair keeps what it needs', () => {
  it('does not clip the failing command output of a repair attempt', () => {
    const failing = run({ plan: 'p'.repeat(40_000) })
    failing.repairs = [
      {
        attempt: 1,
        at: '',
        failedCommands: [{ command: 'npm test', exit: 1, output: 'FAILED '.repeat(500) }],
        implementDiff: '',
        implementReview: null,
      },
    ]
    const { prompt, stats } = composeStageContext(failing, 'implement', 2, 12_000)
    expect(prompt).toContain('FAILED '.repeat(500))
    expect(stats.sections.find((section) => section.name === 'plan output')?.clipped).toBe(true)
  })
})
