import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { RolloutOutcome, Role, StaleBinding } from '../types'

/** Repositories running an older or differently-scoped policy than the Tower would deploy today. */
export function RolloutPanel({ role, refreshKey }: { role: Role; refreshKey: string }) {
  const [stale, setStale] = useState<StaleBinding[]>([])
  const [outcomes, setOutcomes] = useState<RolloutOutcome[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const canPublish = role === 'owner' || role === 'admin'

  const load = useCallback(
    () =>
      api
        .stale()
        .then(setStale)
        .catch(() => setStale([])),
    [],
  )

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  if (stale.length === 0 && !outcomes) return null

  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      setOutcomes(await api.rollout())
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Request failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel rollout" aria-label="Rollout">
      <h3>Out of date</h3>
      {stale.length > 0 && (
        <>
          <ul>
            {stale.map((entry) => (
              <li key={entry.bindingId}>
                <strong>{entry.repositoryName}</strong>: {entry.reasons.join(', ')}
              </li>
            ))}
          </ul>
          {canPublish ? (
            <button type="button" className="primary" disabled={busy} onClick={() => void run()}>
              Republish {stale.length} {stale.length === 1 ? 'repository' : 'repositories'}
            </button>
          ) : (
            <p className="hint">An owner or admin can republish these.</p>
          )}
        </>
      )}
      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      {outcomes && (
        <ul className="outcomes">
          {outcomes.map((outcome) => (
            <li key={outcome.bindingId} className={outcome.ok ? 'ok' : 'failed'}>
              {outcome.repositoryName}: {outcome.ok ? `published v${outcome.policyVersion}` : outcome.error}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
