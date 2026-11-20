import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api } from '../api'
import type { TestHistory, TestHistoryEntry, TestOutcome, TestVerdict } from '../types'

type Filter = 'attention' | TestVerdict | 'all'

const VERDICT: Record<TestVerdict, string> = { flaky: 'Flaky', failing: 'Failing', stable: 'Stable' }
const MARK: Record<TestOutcome, string> = { passed: '✓', failed: '✕', flaky: '~', skipped: '–' }

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

/** Why a test got its verdict, in a sentence. */
export function explain(test: TestHistoryEntry): string {
  if (test.verdict === 'flaky') {
    return test.flakyRuns > 0
      ? `Failed then passed on retry in ${test.flakyRuns} of ${test.runs} runs`
      : `Changed between passing and failing ${test.flips} times in ${test.runs} runs`
  }
  if (test.verdict === 'failing')
    return `Failed in its latest run (${test.failed} of ${test.runs} runs failed)`
  return `Passed in ${test.passed} of ${test.runs} runs`
}

function History({ test }: { test: TestHistoryEntry }) {
  const shown = test.history.slice(0, 20)
  return (
    <span
      className="history-marks"
      role="img"
      aria-label={`Newest first: ${shown.map((entry) => entry.outcome).join(', ')}`}
    >
      {shown.map((entry) => (
        <Link
          key={entry.runId}
          to={`/runs/${entry.runId}`}
          className={`mark ${entry.outcome}`}
          title={`${entry.outcome} in ${entry.runId}`}
          aria-hidden="true"
          tabIndex={-1}
        >
          {MARK[entry.outcome]}
        </Link>
      ))}
    </span>
  )
}

/** Tests of one repository across its recent runs: which are flaky, which are failing, what keeps recurring. */
export function TestHistoryPanel({ bindingId }: { bindingId: string }) {
  const [history, setHistory] = useState<TestHistory | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('attention')

  useEffect(() => {
    let live = true
    setHistory(null)
    setError(null)
    api
      .testHistory(bindingId)
      .then((next) => live && setHistory(next))
      .catch(
        (caught) =>
          live && setError(caught instanceof Error ? caught.message : 'Could not load test history.'),
      )
    return () => {
      live = false
    }
  }, [bindingId])

  if (error)
    return (
      <div className="banner error" role="alert">
        {error}
      </div>
    )
  if (!history) return <p className="meta">Loading…</p>
  if (!history.available)
    return (
      <p className="empty">
        Test history needs the SQLite store. This Tower runs on the JSON file store; run{' '}
        <code>pnpm migrate:sqlite</code> to move over.
      </p>
    )
  if (history.totals.tests === 0)
    return (
      <p className="empty">
        No test results in this repository's last {history.runsConsidered} runs. Import a JUnit or Playwright
        report from a run's Imports tab, or send one from CI, and the tests show up here across runs.
      </p>
    )

  const { totals } = history
  const attention = totals.flaky + totals.failing
  const shown = history.tests.filter((test) =>
    filter === 'all' ? true : filter === 'attention' ? test.verdict !== 'stable' : test.verdict === filter,
  )
  const choices: { id: Filter; label: string }[] = [
    { id: 'attention', label: `Needs attention (${attention})` },
    { id: 'flaky', label: `Flaky (${totals.flaky})` },
    { id: 'failing', label: `Failing (${totals.failing})` },
    { id: 'all', label: `All (${totals.tests})` },
  ]

  return (
    <>
      <section className="panel">
        <h3>Tests across runs</h3>
        <p className="hint">
          {totals.tests} tests reported in {history.runsWithResults} of the last {history.runsConsidered}{' '}
          runs. A test is flaky when a retry turned it green within one run, or when it went back and forth
          between passing and failing. One change of result is a fix or a regression, not flakiness.
        </p>
        <div className="row filters" role="group" aria-label="Which tests to show">
          {choices.map((choice) => (
            <button
              key={choice.id}
              type="button"
              className={filter === choice.id ? 'active' : ''}
              aria-pressed={filter === choice.id}
              onClick={() => setFilter(choice.id)}
            >
              {choice.label}
            </button>
          ))}
        </div>
        {shown.length === 0 ? (
          <p className="empty">
            {filter === 'attention' ? 'No flaky or failing tests in these runs.' : 'No tests match.'}
          </p>
        ) : (
          <div className="table-wrap">
            <table className="test-history">
              <thead>
                <tr>
                  <th scope="col">Test</th>
                  <th scope="col">Verdict</th>
                  <th scope="col">Recent runs, newest first</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((test) => (
                  <tr key={test.identity}>
                    <th scope="row">
                      {test.name}
                      <small className="meta">{[test.suite, test.file].filter(Boolean).join(' · ')}</small>
                    </th>
                    <td>
                      <span className={`badge verdict-${test.verdict}`}>{VERDICT[test.verdict]}</span>
                      <small className="meta">{explain(test)}</small>
                    </td>
                    <td>
                      <History test={test} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {history.tests.length < totals.tests && (
          <p className="meta">
            Showing the first {history.tests.length} of {totals.tests} tests.
          </p>
        )}
      </section>

      {history.clusters.length > 0 && (
        <section className="panel">
          <h3>Failures that keep coming back</h3>
          <p className="hint">The same failure, matched by its fingerprint, across this repository's runs.</p>
          <ul className="clusters">
            {history.clusters.map((cluster) => (
              <li key={cluster.fingerprint}>
                <span>
                  <strong>{cluster.title || cluster.fingerprint}</strong>
                  <small className="meta">
                    {cluster.category.replace(/_/g, ' ')} · {cluster.occurrences} time
                    {cluster.occurrences === 1 ? '' : 's'} in {cluster.runs} run
                    {cluster.runs === 1 ? '' : 's'} · {day(cluster.firstSeen)} to {day(cluster.lastSeen)}
                  </small>
                </span>
                <Link className="button" to={`/runs/${cluster.lastRunId}`}>
                  Latest run
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
