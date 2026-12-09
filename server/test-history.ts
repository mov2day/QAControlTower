import type { FailureCluster, TestHistory, TestHistoryEntry, TestOutcome, TestVerdict } from '../src/types.js'

/** One stored test result, with only what history needs. */
export interface HistoryRow {
  runId: string
  identity: string
  suite: string
  name: string
  file: string | null
  retry: number
  status: string
  durationMs: number | null
}

const FAILED = new Set(['failed', 'errored', 'timedOut', 'interrupted'])

/** What one run says about one test: retried from red to green in the same run is flaky, not passed. */
export function outcomeOf(statuses: string[]): TestOutcome {
  const failed = statuses.some((status) => FAILED.has(status))
  const passed = statuses.includes('passed')
  if (failed && passed) return 'flaky'
  if (failed) return 'failed'
  return passed ? 'passed' : 'skipped'
}

const ORDER: Record<TestVerdict, number> = { flaky: 0, failing: 1, stable: 2 }

/**
 * Per-test history across a repository's recent runs. `runOrder` is newest first and decides both
 * which runs count and the order of each test's history.
 *
 * A test is flaky when one run saw it both fail and pass, or when it changed between passing and
 * failing at least twice across runs. Runs change the code under test, so one change of result is
 * a fix or a regression, not flakiness. It is failing when its most recent result failed.
 */
export function summarizeTestHistory(rows: HistoryRow[], runOrder: string[], limit = 200): TestHistory {
  const position = new Map(runOrder.map((id, index) => [id, index]))
  const byTest = new Map<string, { first: HistoryRow; runs: Map<string, HistoryRow[]> }>()
  for (const row of rows) {
    if (!position.has(row.runId)) continue
    const test = byTest.get(row.identity) ?? { first: row, runs: new Map<string, HistoryRow[]>() }
    test.runs.set(row.runId, [...(test.runs.get(row.runId) ?? []), row])
    byTest.set(row.identity, test)
  }

  const tests: TestHistoryEntry[] = [...byTest.entries()].map(([identity, test]) => {
    const history = [...test.runs.entries()]
      .sort(([a], [b]) => position.get(a)! - position.get(b)!)
      .map(([runId, attempts]) => ({ runId, outcome: outcomeOf(attempts.map((attempt) => attempt.status)) }))
    const decided = history.filter((entry) => entry.outcome !== 'skipped')
    const flips = decided.filter(
      (entry, index) =>
        index > 0 &&
        entry.outcome !== 'flaky' &&
        decided[index - 1].outcome !== 'flaky' &&
        entry.outcome !== decided[index - 1].outcome,
    ).length
    const flakyRuns = decided.filter((entry) => entry.outcome === 'flaky').length
    const durations = [...test.runs.values()]
      .flat()
      .map((attempt) => attempt.durationMs)
      .filter((value): value is number => value !== null)
    const verdict: TestVerdict =
      flakyRuns > 0 || flips >= 2 ? 'flaky' : decided[0]?.outcome === 'failed' ? 'failing' : 'stable'
    return {
      identity,
      suite: test.first.suite,
      name: test.first.name,
      file: test.first.file,
      verdict,
      runs: history.length,
      passed: decided.filter((entry) => entry.outcome === 'passed').length,
      failed: decided.filter((entry) => entry.outcome === 'failed').length,
      flakyRuns,
      flips,
      history,
      lastFailedRunId: decided.find((entry) => entry.outcome !== 'passed')?.runId ?? null,
      meanDurationMs: durations.length
        ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length)
        : null,
    }
  })

  tests.sort(
    (a, b) =>
      ORDER[a.verdict] - ORDER[b.verdict] ||
      b.flakyRuns + b.failed - (a.flakyRuns + a.failed) ||
      a.name.localeCompare(b.name),
  )
  const count = (verdict: TestVerdict) => tests.filter((entry) => entry.verdict === verdict).length
  return {
    available: true,
    runsConsidered: runOrder.length,
    runsWithResults: new Set(rows.filter((row) => position.has(row.runId)).map((row) => row.runId)).size,
    totals: {
      tests: tests.length,
      flaky: count('flaky'),
      failing: count('failing'),
      stable: count('stable'),
    },
    tests: tests.slice(0, limit),
    clusters: [] as FailureCluster[],
  }
}
