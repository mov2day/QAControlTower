// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { AutoReview, Run, Stage, StageAttempt, StageRun, Usage } from '../src/types.js'
import { usageOf } from './opencode-server.js'
import { addUsage, emptyUsage, summarizeRunUsage, totalTokens } from './usage.js'

const usage = (input: number, output = 0): Usage => ({
  ...emptyUsage(),
  input,
  output,
  reportedMessages: 1,
})

const review = (round: number, tokens: number): AutoReview => ({
  round,
  at: '',
  model: 'm',
  verdict: round === 1 ? 'revise' : 'pass',
  findings: [],
  feedback: '',
  checks: [],
  sessionId: null,
  usage: usage(tokens),
})

const stage = (name: Stage, overrides: Partial<StageRun> = {}): StageRun => ({
  stage: name,
  agentId: name,
  status: 'passed',
  sessionId: null,
  startedAt: null,
  endedAt: null,
  output: '',
  diff: '',
  denials: [],
  commands: [],
  flags: [],
  autoReviews: [],
  review: null,
  error: null,
  ...overrides,
})

const attempt = (s: StageRun, ordinal: number): StageAttempt => ({
  id: `att_${ordinal}`,
  stage: s,
  ordinal,
  cause: ordinal === 1 ? 'initial' : 'review_revision',
  previousAttemptId: null,
  supersededBy: 'review_revision',
  archivedAt: '',
})

describe('usageOf', () => {
  it('sums assistant messages and reports how many carried usage', () => {
    const result = usageOf([
      { info: { id: '1', role: 'user' } },
      {
        info: {
          id: '2',
          role: 'assistant',
          tokens: { input: 100, output: 20, cache: { read: 50, write: 5 } },
          cost: 0.01,
        },
      },
      { info: { id: '3', role: 'assistant', tokens: { input: 10, output: 2, reasoning: 3 }, cost: 0.002 } },
    ])
    expect(result).toEqual({
      input: 110,
      output: 22,
      reasoning: 3,
      cacheRead: 50,
      cacheWrite: 5,
      cost: 0.012,
      reportedMessages: 2,
    })
  })

  it('treats a runtime that reports nothing, or zeros, as not reported rather than free', () => {
    expect(
      usageOf([
        { info: { id: '1', role: 'assistant' } },
        { info: { id: '2', role: 'assistant', tokens: { input: 0, output: 0 } } },
      ]).reportedMessages,
    ).toBe(0)
  })

  it('ignores malformed numbers', () => {
    const result = usageOf([
      { info: { id: '1', role: 'assistant', tokens: { input: Number.NaN, output: -5 } as never } },
    ])
    expect(result.reportedMessages).toBe(0)
  })
})

describe('summarizeRunUsage', () => {
  it('splits work, rework and review without counting the archived copy of a review twice', () => {
    const first = stage('research', { usage: usage(1_000), autoReviews: [review(1, 100)] })
    const second = stage('research', { usage: usage(400), autoReviews: [review(1, 100), review(2, 60)] })
    const run = { stages: [second], attempts: [attempt(first, 1)] } as unknown as Run
    const summary = summarizeRunUsage(run)
    expect(summary.workTokens).toBe(1_000)
    expect(summary.reworkTokens).toBe(400)
    expect(summary.reviewTokens).toBe(160)
    expect(summary.totalTokens).toBe(1_560)
    expect(summary.reworkShare).toBeCloseTo((400 + 60) / 1_560, 3)
    expect(summary.byStage[0]).toMatchObject({ stage: 'research', attempts: 2, reviewRounds: 2 })
  })

  it('reports unknown, not zero, when nothing was reported', () => {
    const run = { stages: [stage('research')], attempts: [] } as unknown as Run
    expect(summarizeRunUsage(run)).toMatchObject({ reported: false, totalTokens: 0, reworkShare: null })
  })

  it('adds and totals', () => {
    expect(totalTokens(addUsage(usage(10, 5), usage(1, 1)))).toBe(17)
  })
})
