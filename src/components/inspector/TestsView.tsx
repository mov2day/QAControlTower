import { useEffect, useMemo, useState } from 'react'
import { api } from '../../api'
import type { TestListResponse, TestResult } from '../../types'

const STATUS_TONE: Record<string, string> = {
  passed: 'ok',
  failed: 'bad',
  errored: 'bad',
  timedOut: 'bad',
  interrupted: 'warn',
  skipped: 'neutral',
}

interface Group {
  key: string
  title: string
  results: TestResult[]
}

/** Retries of one test sit together; the last one is its outcome, the earlier ones are kept as they happened. */
function groupResults(results: TestResult[]): Group[] {
  const groups = new Map<string, Group>()
  for (const result of results) {
    const key = `${result.executionId}:${result.identity}`
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        title: `${result.suite ? `${result.suite} › ` : ''}${result.name}${result.project ? ` [${result.project}]` : ''}`,
        results: [],
      }
      groups.set(key, group)
    }
    group.results.push(result)
  }
  return [...groups.values()]
}

export function TestsView({
  runId,
  refreshKey,
  onOpenArtifact,
}: {
  runId: string
  refreshKey: string
  onOpenArtifact: (id: string) => void
}) {
  const [data, setData] = useState<TestListResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [failingOnly, setFailingOnly] = useState(false)
  const [q, setQ] = useState('')

  useEffect(() => {
    api
      .runTests(runId, { failing: failingOnly, q: q || undefined })
      .then((next) => {
        setData(next)
        setError(null)
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : 'Could not load test results.'))
  }, [runId, failingOnly, q, refreshKey])

  const groups = useMemo(() => groupResults(data?.results ?? []), [data])
  if (error) return <p className="banner error">{error}</p>
  if (!data) return <p className="hint">Loading test results…</p>

  return (
    <div className="tests-view">
      {data.executions.length === 0 ? (
        <p className="empty">
          No test results have been imported for this run. A passing command is not test evidence; import a
          JUnit, Playwright or generic report to see suites, cases, retries and attachments here.
        </p>
      ) : (
        <ul className="executions">
          {data.executions.map((execution) => (
            <li key={execution.id}>
              <strong>{execution.framework}</strong>{' '}
              <span className="meta">
                {execution.format} {execution.formatVersion}
              </span>{' '}
              — {execution.counts.total} result(s): {execution.counts.passed} passed,{' '}
              {execution.counts.failed + execution.counts.errored + execution.counts.timedOut} failing,{' '}
              {execution.counts.skipped} skipped. Imported by {execution.importedBy} at{' '}
              {new Date(execution.importedAt).toLocaleString()}
              {execution.attemptId ? (
                <>
                  {' '}
                  for attempt <code>{execution.attemptId}</code>
                </>
              ) : (
                <> (not tied to an attempt)</>
              )}
              .
            </li>
          ))}
        </ul>
      )}
      <form className="trace-filters" onSubmit={(event) => event.preventDefault()} aria-label="Test filters">
        <label>
          Search
          <input
            type="search"
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder="test, suite or error"
          />
        </label>
        <label className="inline">
          <input
            type="checkbox"
            checked={failingOnly}
            onChange={(event) => setFailingOnly(event.target.checked)}
          />
          Only failing results
        </label>
      </form>
      {data.hasMore && (
        <p className="hint">
          Showing the first {data.results.length} results; narrow the search to see others.
        </p>
      )}
      <ul className="test-groups">
        {groups.map((group) => {
          const last = group.results[group.results.length - 1]
          return (
            <li key={group.key} className={`test-group ${STATUS_TONE[last.status]}`}>
              <details open={last.status !== 'passed' && last.status !== 'skipped' && groups.length < 40}>
                <summary>
                  <span className={`badge ${STATUS_TONE[last.status]}`}>{last.status}</span> {group.title}
                  {group.results.length > 1 && <span className="meta"> · {group.results.length} tries</span>}
                  {group.results.length > 1 && last.status === 'passed' && (
                    <span className="badge warn">passed on retry {last.retry}</span>
                  )}
                </summary>
                <ol className="tries">
                  {group.results.map((result) => (
                    <li key={result.id}>
                      <span className={`badge ${STATUS_TONE[result.status]}`}>{result.status}</span> try{' '}
                      {result.retry}
                      {result.durationMs !== null && <span className="meta"> · {result.durationMs} ms</span>}
                      {result.errorMessage && <pre className="error-text">{result.errorMessage}</pre>}
                      {result.attachments.length > 0 && (
                        <ul className="attachments">
                          {result.attachments.map((attachment, index) => (
                            <li key={index}>
                              {attachment.artifactId ? (
                                <button
                                  type="button"
                                  className="link"
                                  onClick={() => onOpenArtifact(attachment.artifactId!)}
                                >
                                  {attachment.name}
                                </button>
                              ) : (
                                <span>
                                  {attachment.name} <span className="badge warn">missing</span>{' '}
                                  <span className="hint">{attachment.missing}</span>
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ol>
              </details>
            </li>
          )
        })}
        {groups.length === 0 && data.executions.length > 0 && <li className="empty">No results match.</li>}
      </ul>
    </div>
  )
}
