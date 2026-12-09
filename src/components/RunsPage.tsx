import { useState } from 'react'
import { Link } from 'react-router'
import { RUNTIME_NAMES } from '../lib/runtimes'
import { relativeTime } from '../lib/time'
import type { DescribedRuntime, Run } from '../types'
import { Icon } from './ui/Icon'

const STATUS_LABEL: Partial<Record<Run['status'], string>> = {
  awaiting_review: 'needs a person',
}

type Bucket = 'all' | 'waiting' | 'running' | 'passed' | 'failed'

const WAITING = ['awaiting_review', 'paused', 'recovery_required']
const RUNNING = ['pending', 'running', 'pause_requested', 'cancelling']
const FAILED = ['failed', 'denied']

const bucketOf = (run: Run): Exclude<Bucket, 'all'> | 'other' =>
  WAITING.includes(run.status)
    ? 'waiting'
    : RUNNING.includes(run.status)
      ? 'running'
      : run.status === 'passed'
        ? 'passed'
        : FAILED.includes(run.status)
          ? 'failed'
          : 'other'

const BUCKETS: { id: Bucket; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'waiting', label: 'Needs a person' },
  { id: 'running', label: 'Running' },
  { id: 'passed', label: 'Passed' },
  { id: 'failed', label: 'Failed' },
]

const runtimeOf = (run: Run): DescribedRuntime | null => run.launch?.runtime ?? null

/** Every run across repositories, newest first, each opening in the Run Inspector. */
export function RunsPage({ runs, loaded }: { runs: Run[]; loaded: boolean }) {
  const [runtime, setRuntime] = useState<'all' | DescribedRuntime>('all')
  const [bucket, setBucket] = useState<Bucket>('all')
  const [query, setQuery] = useState('')
  const present = [...new Set(runs.map(runtimeOf).filter((id): id is DescribedRuntime => id !== null))]
  const needle = query.trim().toLowerCase()
  const onRuntime = runs.filter((run) => runtime === 'all' || runtimeOf(run) === runtime)
  const counts = (id: Bucket) => onRuntime.filter((run) => id === 'all' || bucketOf(run) === id).length
  const sorted = onRuntime
    .filter((run) => bucket === 'all' || bucketOf(run) === bucket)
    .filter((run) => !needle || `${run.task} ${run.repositoryName}`.toLowerCase().includes(needle))
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
  return (
    <div className="page runs-page">
      <header className="page-head">
        <h2>Runs</h2>
        <p className="meta">Every run across governed repositories, newest first.</p>
      </header>
      {loaded && runs.length > 0 && (
        <div className="toolbar">
          <label className="field">
            <Icon name="search" />
            <input
              type="search"
              placeholder="Search task or repository…"
              aria-label="Search runs"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className="chips" role="group" aria-label="Status">
            {BUCKETS.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                className="chip"
                aria-pressed={bucket === id}
                onClick={() => setBucket(id)}
              >
                {label} <i>{counts(id)}</i>
              </button>
            ))}
          </div>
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
        </div>
      )}
      {!loaded ? (
        <p className="hint">Loading…</p>
      ) : sorted.length === 0 ? (
        <p className="empty">
          {runs.length === 0
            ? "No runs yet. Start one from a published repository's Overview."
            : 'No runs match these filters.'}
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
                <th scope="col">
                  <span className="sr-only">Action</span>
                </th>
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
                  <td className="when" title={new Date(run.startedAt).toLocaleString()}>
                    {relativeTime(run.startedAt)}
                  </td>
                  <td className="act">
                    <Link
                      className={bucketOf(run) === 'waiting' ? 'button primary small' : 'button small'}
                      to={`/runs/${run.id}`}
                      aria-label={`${bucketOf(run) === 'waiting' ? 'Review' : 'Open'} ${run.task}`}
                    >
                      {bucketOf(run) === 'waiting' ? 'Review' : 'Open'}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
