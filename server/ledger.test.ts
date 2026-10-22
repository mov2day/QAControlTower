// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { AutoReview, Run, StageAttempt, StageRun, Usage } from '../src/types.js'
import { buildEvidence } from './evidence.js'
import { buildRunLedger } from './ledger.js'

const usage = (input: number): Usage => ({
  input,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
  reportedMessages: 1,
})

const review = (
  round: number,
  verdict: AutoReview['verdict'],
  extra: Partial<AutoReview> = {},
): AutoReview => ({
  round,
  at: `2026-01-01T00:0${round + 2}:00Z`,
  model: 'm',
  verdict,
  findings: [
    { severity: 'blocker', claim: 'c', evidence: 'e', problem: 'p' },
    { severity: 'minor', claim: 'c', evidence: 'e', problem: 'q' },
  ],
  feedback: '',
  checks: [],
  sessionId: null,
  usage: usage(50),
  ...extra,
})

const stage = (over: Partial<StageRun>): StageRun => ({
  stage: 'research',
  agentId: 'research',
  status: 'passed',
  sessionId: null,
  startedAt: '2026-01-01T00:00:10Z',
  endedAt: '2026-01-01T00:00:40Z',
  output: '',
  diff: '',
  denials: [],
  commands: [],
  flags: [],
  review: null,
  error: null,
  ...over,
})

const run = (): Run => {
  const first = stage({
    usage: usage(1_000),
    context: { chars: 4_000, estimatedTokens: 1_000, sections: [] },
  })
  const attempt: StageAttempt = {
    id: 'att_1',
    stage: first,
    ordinal: 1,
    cause: 'initial',
    previousAttemptId: null,
    supersededBy: 'review_revision',
    archivedAt: '2026-01-01T00:03:00Z',
  }
  return {
    id: 'run_1',
    task: 'Explain the cart',
    status: 'passed',
    startedAt: '2026-01-01T00:00:00Z',
    endedAt: '2026-01-01T00:10:00Z',
    scope: {
      intent: 'analysis',
      stages: ['research'],
      skipped: ['plan', 'implement'],
      source: 'auto',
      reason: 'The request asks for analysis.',
      matched: ['explain'],
    },
    budgetWarnedAt: '2026-01-01T00:05:00Z',
    stages: [
      stage({
        startedAt: '2026-01-01T00:03:10Z',
        endedAt: '2026-01-01T00:04:00Z',
        usage: usage(300),
        autoReviews: [review(1, 'revise', { downgraded: 1 }), review(2, 'pass', { noProgress: true })],
      }),
    ],
    attempts: [attempt],
    repairs: [],
    escalation: null,
  } as unknown as Run
}

describe('buildRunLedger', () => {
  it('orders the scope decision, attempts, reviews and budget warning by time', () => {
    const ledger = buildRunLedger(run())
    expect(ledger.entries.map((entry) => entry.kind)).toEqual([
      'scope',
      'attempt',
      'review',
      'attempt',
      'review',
      'budget',
    ])
    expect(ledger.entries[0].detail).toContain('Not needed: plan, implement')
  })

  it('shows tokens, context and the reviewer-loop signals on the entries they belong to', () => {
    const { entries } = buildRunLedger(run())
    expect(entries[1]).toMatchObject({ tokens: 1_000, contextTokens: 1_000 })
    expect(entries[1].title).toContain('attempt 1 (initial)')
    expect(entries[3].title).toContain('attempt 2 (review_revision)')
    expect(entries[2].detail).toContain('1 blocking, 1 minor')
    expect(entries[2].detail).toContain('1 new major finding(s) treated as notes')
    expect(entries[4].detail).toContain('loop ended')
  })

  it('totals match the run usage summary', () => {
    const ledger = buildRunLedger(run())
    expect(ledger.usage).toMatchObject({
      reported: true,
      workTokens: 1_000,
      reworkTokens: 300,
      reviewTokens: 100,
    })
  })

  it('goes into the evidence bundle, so an exported run carries its effort account', () => {
    const state = { bindings: [], runs: [run()], audit: [], settings: { repositoryRoots: [] } }
    const bundle = buildEvidence(state, 'run_1')!
    expect(bundle.ledger.usage.totalTokens).toBe(1_400)
  })

  it('copes with a run recorded before scope and usage existed', () => {
    const old = {
      ...run(),
      scope: undefined,
      budgetWarnedAt: undefined,
      attempts: undefined,
    } as unknown as Run
    old.stages = [stage({})]
    const ledger = buildRunLedger(old)
    expect(ledger.scope).toBeNull()
    expect(ledger.usage.reported).toBe(false)
    expect(ledger.entries).toHaveLength(1)
  })
})
