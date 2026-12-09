import { describe, expect, it } from 'vitest'
import { outcomeOf, summarizeTestHistory, type HistoryRow } from './test-history.js'

const row = (
  runId: string,
  name: string,
  status: string,
  retry = 0,
  durationMs: number | null = 100,
): HistoryRow => ({
  runId,
  identity: `cart.spec.ts::${name}`,
  suite: 'cart',
  name,
  file: 'cart.spec.ts',
  retry,
  status,
  durationMs,
})

// Newest first, as the Tower stores runs.
const RUNS = ['run_5', 'run_4', 'run_3', 'run_2', 'run_1']

describe('outcomeOf', () => {
  it('calls a retry that went green flaky, not passed', () => {
    expect(outcomeOf(['failed', 'passed'])).toBe('flaky')
    expect(outcomeOf(['timedOut', 'passed'])).toBe('flaky')
    expect(outcomeOf(['failed', 'failed'])).toBe('failed')
    expect(outcomeOf(['errored'])).toBe('failed')
    expect(outcomeOf(['passed'])).toBe('passed')
    expect(outcomeOf(['skipped'])).toBe('skipped')
  })
})

describe('summarizeTestHistory', () => {
  it('tells flaky, failing and stable tests apart', () => {
    const rows = [
      // Retried green in one run.
      ...RUNS.filter((run) => run !== 'run_3').map((run) => row(run, 'adds an item', 'passed')),
      row('run_3', 'adds an item', 'failed', 0),
      row('run_3', 'adds an item', 'passed', 1),
      // Back and forth across runs.
      row('run_5', 'applies a coupon', 'passed'),
      row('run_4', 'applies a coupon', 'failed'),
      row('run_3', 'applies a coupon', 'passed'),
      row('run_2', 'applies a coupon', 'failed'),
      // Broke once and stayed broken: a regression.
      row('run_5', 'totals the cart', 'failed'),
      row('run_4', 'totals the cart', 'failed'),
      row('run_3', 'totals the cart', 'passed'),
      // Was broken, got fixed.
      row('run_5', 'empties the cart', 'passed'),
      row('run_4', 'empties the cart', 'passed'),
      row('run_3', 'empties the cart', 'failed'),
      // A run outside the window is ignored.
      row('run_0', 'empties the cart', 'failed'),
    ]
    const history = summarizeTestHistory(rows, RUNS)
    const by = (name: string) => history.tests.find((test) => test.name === name)!

    expect(by('adds an item')).toMatchObject({
      verdict: 'flaky',
      flakyRuns: 1,
      runs: 5,
      passed: 4,
      failed: 0,
    })
    expect(by('adds an item').history.map((entry) => entry.outcome)).toEqual([
      'passed',
      'passed',
      'flaky',
      'passed',
      'passed',
    ])
    expect(by('applies a coupon')).toMatchObject({ verdict: 'flaky', flips: 3, flakyRuns: 0 })
    expect(by('totals the cart')).toMatchObject({ verdict: 'failing', flips: 1, lastFailedRunId: 'run_5' })
    expect(by('empties the cart')).toMatchObject({
      verdict: 'stable',
      flips: 1,
      lastFailedRunId: 'run_3',
      runs: 3,
    })

    expect(history.totals).toEqual({ tests: 4, flaky: 2, failing: 1, stable: 1 })
    expect(history).toMatchObject({ available: true, runsConsidered: 5, runsWithResults: 5 })
    // What needs attention comes first.
    expect(history.tests.map((test) => test.verdict)).toEqual(['flaky', 'flaky', 'failing', 'stable'])
  })

  it('does not let skipped runs count as a change, and averages the durations it has', () => {
    const history = summarizeTestHistory(
      [
        row('run_5', 'checks out', 'passed', 0, 300),
        row('run_4', 'checks out', 'skipped', 0, null),
        row('run_3', 'checks out', 'passed', 0, 100),
      ],
      RUNS,
    )
    expect(history.tests[0]).toMatchObject({
      verdict: 'stable',
      flips: 0,
      runs: 3,
      passed: 2,
      meanDurationMs: 200,
    })
  })

  it('reports nothing for no results, and caps a long list while keeping the totals', () => {
    expect(summarizeTestHistory([], RUNS)).toMatchObject({ runsWithResults: 0, tests: [] })
    const many = Array.from({ length: 5 }, (_, index) => row('run_5', `test ${index}`, 'passed'))
    const capped = summarizeTestHistory(many, RUNS, 2)
    expect(capped.tests).toHaveLength(2)
    expect(capped.totals.tests).toBe(5)
  })
})
