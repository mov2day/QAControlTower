import { useState } from 'react'
import { Link } from 'react-router'
import { RUNTIME_NAMES } from '../lib/runtimes'
import type { DescribedRuntime, Run } from '../types'

const STATUS_LABEL: Partial<Record<Run['status'], string>> = {
  awaiting_review: 'needs a person',
}

const runtimeOf = (run: Run): DescribedRuntime | null => run.launch?.runtime ?? null

/** Every run across repositories, newest first, each opening in the Run Inspector. */
export function RunsPage({ runs, loaded }: { runs: Run[]; loaded: boolean }) {
  const [runtime, setRuntime] = useState<'all' | DescribedRuntime>('all')
  const present = [...new Set(runs.map(runtimeOf).filter((id): id is DescribedRuntime => id !== null))]
  const sorted = [...runs]
    .filter((run) => runtime === 'all' || runtimeOf(run) === runtime)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
  return (
    <div className="page">
      <header className="page-head">
        <h2>Runs</h2>
        <p className="meta">Every run across governed repositories, newest first.</p>
        {present.length > 1 && (
          <label className="inline">
            Runtime{' '}
            <select
              value={runtime}
              onChange={(event) => setRuntime(event.target.value as 'all' | DescribedRuntime)}
            >
              <option value="all">All runtimes</option>
              {present.map((id) => (
                <option key={id} value={id}>
                  {RUNTIME_NAMES[id]}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>
      {!loaded ? (
        <p className="hint">Loading…</p>
      ) : sorted.length === 0 ? (
        <p className="empty">
          {runs.length === 0
            ? "No runs yet. Start one from a published repository's Overview."
            : 'No runs on this runtime.'}
        </p>
      ) : (
        <div className="table-wrap">
          <table className="runs-table">
            <thead>
              <tr>
                <th scope="col">Task</th>
                <th scope="col">Repository</th>
                <th scope="col">Runtime</th>
                <th scope="col">Status</th>
                <th scope="col">Started</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((run) => (
                <tr key={run.id}>
                  <td>
                    <Link to={`/runs/${run.id}`}>{run.task}</Link>
                  </td>
                  <td>
                    <Link to={`/bindings/${run.bindingId}`}>{run.repositoryName}</Link>
                  </td>
                  <td>
                    {run.launch
                      ? `${RUNTIME_NAMES[run.launch.runtime]} ${run.launch.version ?? ''}`.trim()
                      : 'not recorded'}
                  </td>
                  <td>
                    <span className={`badge ${run.status}`}>
                      {STATUS_LABEL[run.status] ?? run.status.replace(/_/g, ' ')}
                    </span>
                  </td>
                  <td className="when">{new Date(run.startedAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
