import { useEffect, useState } from 'react'
import { api } from '../api'
import { DEFAULT_OFFLINE, type Binding, type PolicyFileStatus } from '../types'

interface Props {
  binding: Binding
  patch: (changes: Partial<Binding>) => unknown
}

const LABEL: Record<PolicyFileStatus['state'], string> = {
  valid: 'signed and current',
  grace: 'expired, running in grace period',
  expired: 'expired — the repository is failing closed',
  tampered: 'does not match its signature — failing closed',
  unsigned: 'unsigned — failing closed',
  missing: 'not deployed',
}

/** What a governed repository does if the Tower stops renewing its signed policy. */
export function OfflinePanel({ binding, patch }: Props) {
  const offline = { ...DEFAULT_OFFLINE, ...binding.offline }
  const [status, setStatus] = useState<PolicyFileStatus | null>(null)

  useEffect(() => {
    if (binding.status === 'draft') return
    let live = true
    const load = () =>
      api
        .policyStatus(binding.id)
        .then((next) => live && setStatus(next))
        .catch(() => live && setStatus(null))
    void load()
    const timer = setInterval(load, 15_000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [binding.id, binding.status, binding.policyVersion])

  const set = (changes: Partial<typeof offline>) => patch({ offline: { ...offline, ...changes } })

  return (
    <section className="panel">
      <h3>If the Tower goes offline</h3>
      <p className="hint">
        The policy in the repository is signed and expires. The Tower renews it while it runs. If it stops,
        the plugin either denies every tool at expiry or keeps the same policy for a short grace period. Grace
        never broadens authority. Prefer fail closed for high-risk repositories.
      </p>
      <div className="row">
        <label>
          Mode
          <select
            aria-label="Offline mode"
            value={offline.mode}
            onChange={(event) =>
              set({
                mode: event.target.value as typeof offline.mode,
                graceMinutes: event.target.value === 'grace' ? Math.max(offline.graceMinutes, 30) : 0,
              })
            }
          >
            <option value="fail-closed">Fail closed</option>
            <option value="grace">Grace period</option>
          </select>
        </label>
        <label>
          Valid for (minutes)
          <input
            type="number"
            min={5}
            aria-label="Policy lifetime in minutes"
            value={offline.ttlMinutes}
            onChange={(event) => set({ ttlMinutes: Math.max(5, Number(event.target.value) || 5) })}
          />
        </label>
        {offline.mode === 'grace' && (
          <label>
            Grace (minutes)
            <input
              type="number"
              min={0}
              aria-label="Grace period in minutes"
              value={offline.graceMinutes}
              onChange={(event) => set({ graceMinutes: Math.max(0, Number(event.target.value) || 0) })}
            />
          </label>
        )}
      </div>
      {status && (
        <p className={`policy-status ${status.state}`} role="status">
          Deployed policy: {LABEL[status.state]}
          {'expiresAt' in status && status.expiresAt
            ? ` (expires ${new Date(status.expiresAt).toLocaleString()})`
            : ''}
        </p>
      )}
    </section>
  )
}
