import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { api } from '../../api'
import type { FailureCategory, FailureListResponse } from '../../types'

const CATEGORY: Record<FailureCategory, { label: string; hint: string }> = {
  test_assertion: { label: 'Test assertion', hint: 'A test’s own assertion did not hold.' },
  test_environment: {
    label: 'Test environment',
    hint: 'The error text points at connectivity or a browser, not at an assertion.',
  },
  agent_execution: {
    label: 'Agent execution',
    hint: 'A command or stage the agent ran failed; no test report has classified it as an assertion failure.',
  },
  policy_denial: {
    label: 'Policy denial',
    hint: 'A rule refused an action. This is governance working, not a defect.',
  },
  tower_system: {
    label: 'Tower or capture',
    hint: 'Evidence is incomplete: events never arrived, or a call has no recorded completion.',
  },
  evidence_ingestion: { label: 'Evidence import', hint: 'A submitted report was rejected.' },
  unknown: {
    label: 'Unclassified',
    hint: 'The evidence does not say what kind of failure this is, and the Tower does not guess.',
  },
}

const RESOLUTION: Record<string, string> = {
  open: 'open',
  verified_pending_review: 'passed later, awaiting required review',
  resolved: 'resolved by later verification',
}

export function FailuresView({ runId, refreshKey }: { runId: string; refreshKey: string }) {
  const [data, setData] = useState<FailureListResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .runFailures(runId)
      .then((next) => {
        setData(next)
        setError(null)
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : 'Could not load failures.'))
  }, [runId, refreshKey])

  const grouped = useMemo(() => {
    const out = new Map<FailureCategory, FailureListResponse['failures']>()
    for (const failure of data?.failures ?? [])
      out.set(failure.category, [...(out.get(failure.category) ?? []), failure])
    return [...out.entries()]
  }, [data])

  if (error) return <p className="banner error">{error}</p>
  if (!data) return <p className="hint">Loading failures…</p>
  if (data.failures.length === 0) {
    return (
      <p className="empty">
        No failures are recorded for this run. That reflects the evidence captured so far, not a guarantee.
      </p>
    )
  }

  return (
    <div className="failures-view">
      {grouped.map(([category, failures]) => (
        <section key={category} aria-label={CATEGORY[category].label}>
          <h4>
            {CATEGORY[category].label} <span className="meta">· {failures.length}</span>
          </h4>
          <p className="hint">{CATEGORY[category].hint}</p>
          <ul className="failure-list">
            {failures.map((failure) => {
              const reach = data.reach[failure.fingerprint]
              return (
                <li key={failure.id} className={`failure ${failure.severity}`}>
                  <header>
                    <strong>{failure.title}</strong>
                    <span
                      className={`badge ${failure.resolution === 'resolved' ? 'ok' : failure.resolution === 'open' ? 'bad' : 'warn'}`}
                    >
                      {RESOLUTION[failure.resolution]}
                    </span>
                  </header>
                  <p>
                    <span className="label">Observed</span> {failure.observation}
                  </p>
                  {failure.inference && (
                    <p>
                      <span className="label">Inferred</span> {failure.inference}
                    </p>
                  )}
                  <p className="meta">
                    {failure.attemptId ? (
                      <Link
                        to={`?attempt=${failure.attemptId}`}
                        onClick={() => window.scrollTo?.({ top: 0 })}
                      >
                        Show attempt events
                      </Link>
                    ) : (
                      'Not tied to an attempt'
                    )}
                    {' · '}
                    fingerprint <code>{failure.fingerprint}</code>
                    {reach && reach.runs > 1 && (
                      <>
                        {' '}
                        · seen in {reach.runs} runs of this repository ({reach.occurrences} times)
                      </>
                    )}
                    {failure.resolvedBy && (
                      <>
                        {' '}
                        · later passing attempt <code>{failure.resolvedBy.attemptId}</code>
                      </>
                    )}
                    {failure.refinedBy && <> · explained by a test failure in the same attempt</>}
                  </p>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
