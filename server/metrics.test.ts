import { describe, expect, it } from 'vitest'
import type { Run, TowerState } from '../src/types.js'
import { computeMetrics } from './metrics.js'

const now = new Date('2026-03-31T12:00:00Z')
const at = (daysAgo: number, minutes = 0) =>
  new Date(now.getTime() - daysAgo * 86_400_000 + minutes * 60_000).toISOString()

const run = (overrides: Partial<Run> & { id: string }): Run =>
  ({
    bindingId: 'b',
    repositoryPath: '/r',
    repositoryName: 'shop',
    policyVersion: 1,
    task: 't',
    status: 'passed',
    stages: [],
    repairs: [],
    escalation: null,
    startedAt: at(1),
    endedAt: at(1, 10),
    ...overrides,
  }) as Run

const stage = (overrides: Record<string, unknown> = {}) => ({
  stage: 'plan',
  agentId: 'planner',
  status: 'passed',
  sessionId: null,
  startedAt: null,
  endedAt: at(1, 2),
  output: '',
  diff: '',
  denials: [],
  commands: [],
  flags: [],
  review: null,
  error: null,
  ...overrides,
})

const state = (runs: Run[]): TowerState => ({
  bindings: [],
  runs,
  audit: [],
  settings: { repositoryRoots: [] },
})

describe('computeMetrics', () => {
  it('filters by recorded runtime and launch path without guessing older runs', () => {
    const launch = (runtime: 'opencode' | 'codex', launchPath: 'tower' | 'manual') =>
      ({ runtime, launchPath }) as Run['launch']
    const data = state([
      run({ id: 'a', launch: launch('codex', 'tower') }),
      run({ id: 'b', launch: launch('codex', 'manual') }),
      run({ id: 'c', launch: launch('opencode', 'tower') }),
      run({ id: 'old' }),
    ])
    expect(computeMetrics(data, 30, now, { runtime: 'codex' }).runs.total).toBe(2)
    expect(computeMetrics(data, 30, now, { runtime: 'codex', launchPath: 'tower' }).runs.total).toBe(1)
    expect(computeMetrics(data, 30, now, { runtime: 'unknown', launchPath: 'unknown' }).runs.total).toBe(1)
    expect(computeMetrics(data, 30, now, { runtime: 'unknown', launchPath: 'tower' }).runs.total).toBe(0)
  })
  it('buckets runs per day, zero days included, and sizes the previous window', () => {
    const data = state([
      run({ id: 'a', startedAt: at(0, -60) }),
      run({ id: 'b', startedAt: at(0, -30), status: 'failed' }),
      run({ id: 'c', startedAt: at(2), status: 'awaiting_review', endedAt: null }),
      run({ id: 'edge', startedAt: at(30, 5) }),
      run({ id: 'prev1', startedAt: at(40) }),
      run({ id: 'prev2', startedAt: at(45), status: 'failed' }),
      run({ id: 'ancient', startedAt: at(100) }),
    ])
    const metrics = computeMetrics(data, 30, now)
    expect(metrics.daily).toHaveLength(30)
    expect(metrics.daily.at(-1)).toEqual({ date: '2026-03-31', runs: 2, passed: 1, failed: 1, waiting: 0 })
    expect(metrics.daily.find((day) => day.date === '2026-03-29')).toMatchObject({ runs: 1, waiting: 1 })
    expect(metrics.daily.find((day) => day.date === '2026-03-30')).toMatchObject({ runs: 0 })
    expect(metrics.daily.reduce((sum, day) => sum + day.runs, 0)).toBe(metrics.runs.total)
    expect(metrics.previous).toEqual({ runs: 2, passed: 1, finished: 2 })
  })
  it('is well-defined with no runs', () => {
    const metrics = computeMetrics(state([]), 30, now)
    expect(metrics.runs).toEqual({ total: 0, byStatus: {}, meanMinutes: null, meanRepairs: null })
    expect(metrics.denials).toEqual([])
    expect(metrics.reviewTurnaround).toEqual({ decided: 0, waiting: 0, meanMinutes: null, maxMinutes: null })
  })

  it('counts runs by status and averages duration and repairs over the window only', () => {
    const metrics = computeMetrics(
      state([
        run({ id: 'a', endedAt: at(1, 10), repairs: [{}, {}] as Run['repairs'] }),
        run({ id: 'b', status: 'failed', endedAt: at(1, 20) }),
        run({ id: 'old', startedAt: at(45), endedAt: at(45, 500) }),
      ]),
      30,
      now,
    )
    expect(metrics.runs.total).toBe(2)
    expect(metrics.runs.byStatus).toEqual({ passed: 1, failed: 1 })
    expect(metrics.runs.meanMinutes).toBe(15)
    expect(metrics.runs.meanRepairs).toBe(1)
  })

  it('ranks denials by rule and escalations by reason', () => {
    const denial = (ruleId: string) => ({ at: 't', tool: 'edit', ruleId, target: 'x', detail: '' })
    const metrics = computeMetrics(
      state([
        run({
          id: 'a',
          stages: [
            stage({ denials: [denial('PATH-A'), denial('PATH-A'), denial('SKILL-NOT-SELECTED')] }),
          ] as never,
        }),
        run({
          id: 'b',
          escalation: { reason: 'assertion_changed', stage: 'implement', detail: '', at: 't' },
        }),
        run({
          id: 'c',
          escalation: { reason: 'assertion_changed', stage: 'implement', detail: '', at: 't' },
        }),
      ]),
      30,
      now,
    )
    expect(metrics.denials).toEqual([
      { ruleId: 'PATH-A', count: 2 },
      { ruleId: 'SKILL-NOT-SELECTED', count: 1 },
    ])
    expect(metrics.escalations).toEqual([{ reason: 'assertion_changed', count: 2 }])
  })

  it('counts denials from attempts superseded by a rework round', () => {
    const denial = (ruleId: string) => ({ at: 't', tool: 'edit', ruleId, target: 'x', detail: '' })
    const metrics = computeMetrics(
      state([
        run({
          id: 'a',
          stages: [stage({ stage: 'implement', denials: [] })] as never,
          attempts: [
            {
              id: 'att_1',
              ordinal: 1,
              cause: 'initial',
              previousAttemptId: null,
              supersededBy: 'review_revision',
              archivedAt: at(1, 5),
              stage: stage({ stage: 'implement', denials: [denial('DEFAULT-DENY'), denial('DEFAULT-DENY')] }),
            },
          ] as never,
        }),
      ]),
      30,
      now,
    )
    expect(metrics.denials).toEqual([{ ruleId: 'DEFAULT-DENY', count: 2 }])
    expect(metrics.repositories[0].denials).toBe(2)
  })

  it('measures how long humans take to decide, and how many are still waiting', () => {
    const decided = (minutes: number) =>
      stage({ endedAt: at(1, 0), review: { decision: 'approved', note: '', at: at(1, minutes) } })
    const metrics = computeMetrics(
      state([
        run({ id: 'a', stages: [decided(10), decided(50), stage({ status: 'awaiting_review' })] as never }),
      ]),
      30,
      now,
    )
    expect(metrics.reviewTurnaround).toEqual({ decided: 2, waiting: 1, meanMinutes: 30, maxMinutes: 50 })
  })

  it('tallies automated review verdicts and per-repository results', () => {
    const review = (verdict: string) => ({
      round: 1,
      at: 't',
      model: 'm',
      verdict,
      findings: [],
      feedback: '',
      checks: [],
      sessionId: null,
    })
    const metrics = computeMetrics(
      state([
        run({ id: 'a', stages: [stage({ autoReviews: [review('revise'), review('pass')] })] as never }),
        run({ id: 'b', repositoryName: 'other', status: 'failed' }),
      ]),
      30,
      now,
    )
    expect(metrics.autoReview).toEqual({ pass: 1, revise: 1, fail: 0, skipped: 0 })
    expect(metrics.repositories).toEqual([
      { name: 'shop', runs: 1, passed: 1, denials: 0 },
      { name: 'other', runs: 1, passed: 0, denials: 0 },
    ])
  })

  it('totals runtime-reported tokens, keeps unreported runs apart, and counts rework rounds', () => {
    const usage = (input: number) => ({
      input,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0.5,
      reportedMessages: 1,
    })
    const metrics = computeMetrics(
      state([
        run({
          id: 'a',
          scope: { intent: 'plan', stages: ['plan'], skipped: [], source: 'auto', reason: '', matched: [] },
          stages: [stage({ usage: usage(1_000) }) as never],
          attempts: [
            {
              id: 'x',
              ordinal: 1,
              cause: 'initial',
              previousAttemptId: null,
              supersededBy: 'review_revision',
              archivedAt: '',
              stage: stage({ usage: usage(500) }) as never,
            },
          ],
        }),
        run({ id: 'b', stages: [stage() as never] }),
      ]),
      30,
      now,
    )
    expect(metrics.usage).toMatchObject({
      reportedRuns: 1,
      unreportedRuns: 1,
      totalTokens: 1_500,
      meanTokensPerRun: 1_500,
      cost: 1,
      reworkRounds: [{ stage: 'plan', rounds: 1 }],
    })
    expect(metrics.usage.scopes).toEqual([
      { intent: 'plan', runs: 1 },
      { intent: 'unrecorded', runs: 1 },
    ])
    expect(metrics.usage.byStage).toEqual([{ stage: 'plan', tokens: 1_500 }])
  })
})
