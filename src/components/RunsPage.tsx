import { Link } from 'react-router'
import type { Run } from '../types'

const STATUS_LABEL: Partial<Record<Run['status'], string>> = {
  awaiting_review: 'needs a person',
}

/** Every run across repositories, newest first, each opening in the Run Inspector. */
export function RunsPage({ runs, loaded }: { runs: Run[]; loaded: boolean }) {
  const sorted = [...runs].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
  return (
    <div className="page">
      <header className="page-head">
        <h2>Runs</h2>
        <p className="meta">Every run across governed repositories, newest first.</p>
      </header>
      {!loaded ? (
        <p className="hint">Loading…</p>
      ) : sorted.length === 0 ? (
        <p className="empty">No runs yet. Start one from a published repository's Overview.</p>
      ) : (
        <div className="table-wrap">
          <table className="runs-table">
            <thead>
              <tr>
                <th scope="col">Task</th>
                <th scope="col">Repository</th>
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
