import { useCallback, useEffect, useState } from 'react'
import { api } from '../../api'
import type { Tower } from '../../hooks/useTower'
import { LEVEL_LABEL, RUNTIME_NAMES } from '../../lib/runtimes'
import type { Binding, RuntimeCoverageRow } from '../../types'

/**
 * One workflow, every runtime. Each runtime keeps its own binding (grants, models, verification); this shows
 * which exist, whether their stages and rules match this one, what each can back per launch path, and publishes
 * them together with a result per runtime.
 */
export function RuntimeCoveragePanel({ binding, tower }: { binding: Binding; tower: Tower }) {
  const { guard, busy } = tower
  const [rows, setRows] = useState<RuntimeCoverageRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [published, setPublished] = useState<Record<string, string>>({})

  const load = useCallback(() => {
    api
      .runtimeCoverage(binding.id)
      .then((answer) => {
        setRows(answer.runtimes)
        setError(null)
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : 'Could not load runtimes.'))
  }, [binding.id])
  useEffect(load, [load, binding.updatedAt, binding.policyVersion])

  const own = binding.runtime ?? 'opencode'
  const others = (rows ?? []).filter((row) => row.runtime !== own)
  const missing = others.filter((row) => row.bindingId === null)
  const drifted = others.filter((row) => row.inSync === false)

  const publishAll = async () => {
    const outcome: Record<string, string> = {}
    for (const row of rows ?? []) {
      if (!row.bindingId) continue
      try {
        const saved = await api.publish(row.bindingId)
        outcome[row.runtime] = saved.lastDeployment?.verification.ok
          ? `published v${saved.policyVersion}, verified`
          : `published v${saved.policyVersion}, verification problems: ${saved.lastDeployment?.verification.problems.join(' | ')}`
      } catch (caught) {
        outcome[row.runtime] = `not published: ${caught instanceof Error ? caught.message : 'failed'}`
      }
    }
    setPublished(outcome)
  }

  return (
    <section className="panel runtime-coverage" aria-labelledby="runtime-coverage-heading">
      <h3 id="runtime-coverage-heading">This workflow on every runtime</h3>
      <p className="hint">
        The stages, file rules, review gates and budgets of this repository can be given to each runtime. Models,
        MCP servers and plugins stay with the runtime. Each runtime is verified and published on its own.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {!rows && !error && <p className="hint">Checking runtimes…</p>}
      {rows && (
        <table className="coverage-table">
          <thead>
            <tr>
              <th scope="col">Runtime</th>
              <th scope="col">Policy</th>
              <th scope="col">Last verification</th>
              <th scope="col">Required guarantees (Tower run / opened directly)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.runtime}>
                <th scope="row">
                  {RUNTIME_NAMES[row.runtime]}
                  {row.runtime === own && <span className="chip"> this one</span>}
                </th>
                <td>
                  {row.bindingId === null ? (
                    <span className="chip muted">no policy</span>
                  ) : (
                    <>
                      <span className="chip">{row.status}</span> v{row.policyVersion}{' '}
                      {row.inSync === false && <span className="chip warn">workflow differs</span>}
                    </>
                  )}
                </td>
                <td>
                  {row.verification ? (
                    <>
                      {row.verification.ok ? 'Passed' : 'Problems'} ({row.verification.mode}
                      {row.verification.version ? `, ${row.verification.version}` : ''})
                      {!row.verification.ok && (
                        <ul>
                          {row.verification.problems.map((problem) => (
                            <li key={problem}>{problem}</li>
                          ))}
                        </ul>
                      )}
                    </>
                  ) : (
                    'Not published'
                  )}
                  {published[row.runtime] && <p className="hint">{published[row.runtime]}</p>}
                </td>
                <td>
                  <ul className="guarantee-list">
                    {row.guarantees.map((g) => (
                      <li key={g.guarantee} title={g.title}>
                        {g.guarantee}: {LEVEL_LABEL[g.tower]} / {LEVEL_LABEL[g.manual]}
                      </li>
                    ))}
                  </ul>
                  {row.needsTowerRun.length > 0 && (
                    <p className="notice">
                      {row.needsTowerRun.join(', ')} hold only on runs started from the Tower. Opening{' '}
                      {RUNTIME_NAMES[row.runtime]} directly in this repository does not give them, so a
                      workflow that depends on them must be started here.
                    </p>
                  )}
                  {row.unavailable.length > 0 && (
                    <p className="hint">{row.unavailable.join(', ')}: not available on this runtime.</p>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row">
        {missing.length > 0 && (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() =>
              guard('replicate', async () => {
                await api.replicate(binding.id, { runtimes: missing.map((row) => row.runtime) })
                load()
              })
            }
          >
            Create for {missing.map((row) => RUNTIME_NAMES[row.runtime]).join(' and ')}
          </button>
        )}
        {drifted.length > 0 && (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() =>
              guard('replicate', async () => {
                await api.replicate(binding.id, { runtimes: drifted.map((row) => row.runtime), sync: true })
                load()
              })
            }
          >
            Copy this workflow to {drifted.map((row) => RUNTIME_NAMES[row.runtime]).join(' and ')}
          </button>
        )}
        {(rows ?? []).filter((row) => row.bindingId).length > 1 && (
          <button type="button" disabled={busy !== null} onClick={() => guard('publish-all', publishAll)}>
            Publish every runtime
          </button>
        )}
      </div>
      <p className="hint">Copying changes drafts only. Nothing is enforced until that runtime is published.</p>
    </section>
  )
}
