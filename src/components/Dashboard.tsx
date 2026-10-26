import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Metrics } from '../types'

const minutes = (value: number | null) => {
  if (value === null) return '–'
  return value >= 60 ? `${(value / 60).toFixed(1)} h` : `${value} min`
}

function Bars({ rows, empty }: { rows: { label: string; count: number }[]; empty: string }) {
  if (rows.length === 0) return <p className="hint">{empty}</p>
  const top = Math.max(...rows.map((row) => row.count))
  return (
    <ul className="bars">
      {rows.slice(0, 8).map((row) => (
        <li key={row.label}>
          <span className="label">{row.label}</span>
          <span
            className="bar"
            style={{ width: `${Math.max(4, (row.count / top) * 100)}%` }}
            aria-hidden="true"
          />
          <span className="count">{row.count}</span>
        </li>
      ))}
    </ul>
  )
}

const compact = (value: number) =>
  value >= 1_000_000
    ? `${(value / 1_000_000).toFixed(1)}M`
    : value >= 1_000
      ? `${(value / 1_000).toFixed(1)}k`
      : String(value)

/** Tokens as the runtime reported them, and where rework is going; unreported runs are counted, not guessed. */
function UsageSummary({ usage }: { usage: Metrics['usage'] }) {
  const manual =
    usage.manual && usage.manual.tokens > 0 ? (
      <p className="hint" data-testid="usage-manual">
        Plain <code>opencode</code> sessions: {compact(usage.manual.tokens)} tokens across{' '}
        {usage.manual.sessions} session(s), reported by the plugin (not attributed to a run).
      </p>
    ) : null
  if (usage.reportedRuns === 0) {
    return (
      <>
        <p className="hint" data-testid="usage-none">
          Token use: the runtime reported none for {usage.unreportedRuns} run(s), so spend is unknown.
        </p>
        {manual}
      </>
    )
  }
  return (
    <div data-testid="usage-summary">
      <h3>Tokens and effort</h3>
      <dl className="tiles">
        <div>
          <dt>Tokens used</dt>
          <dd>{compact(usage.totalTokens)}</dd>
        </div>
        <div>
          <dt>Tokens per run</dt>
          <dd>{usage.meanTokensPerRun === null ? '–' : compact(usage.meanTokensPerRun)}</dd>
        </div>
        <div>
          <dt>Spent on rework</dt>
          <dd>{usage.reworkShare === null ? '–' : `${Math.round(usage.reworkShare * 100)}%`}</dd>
        </div>
        {usage.cost > 0 && (
          <div>
            <dt>Reported cost</dt>
            <dd>{usage.cost.toFixed(2)}</dd>
          </div>
        )}
      </dl>
      <div className="columns">
        <div>
          <h3>Tokens by stage</h3>
          <Bars rows={usage.byStage.map((row) => ({ label: row.stage, count: row.tokens }))} empty="None." />
        </div>
        <div>
          <h3>Rework rounds by stage</h3>
          <Bars
            rows={usage.reworkRounds.map((row) => ({ label: row.stage, count: row.rounds }))}
            empty="No stage was sent back."
          />
        </div>
      </div>
      <p className="hint">
        Stages chosen: {usage.scopes.map((row) => `${row.intent} ${row.runs}`).join(' · ') || 'none'}.
        {usage.unreportedRuns > 0 &&
          ` ${usage.unreportedRuns} run(s) reported no tokens and are not counted.`}
      </p>
      {manual}
    </div>
  )
}

/** How the governed agents have actually behaved: what was blocked, what needed a human, how long it took. */
export function Dashboard() {
  const [days, setDays] = useState(30)
  const [metrics, setMetrics] = useState<Metrics | null>(null)

  useEffect(() => {
    let live = true
    const load = () =>
      api
        .metrics(days)
        .then((next) => live && setMetrics(next))
        .catch(() => undefined)
    void load()
    const timer = setInterval(load, 10_000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [days])

  if (!metrics) return null
  const { runs, reviewTurnaround: turnaround } = metrics

  return (
    <section className="dashboard" aria-label="Dashboard">
      <header className="row">
        <h2>Last {metrics.windowDays} days</h2>
        <select
          aria-label="Dashboard window"
          value={days}
          onChange={(event) => setDays(Number(event.target.value))}
        >
          {[7, 30, 90].map((value) => (
            <option key={value} value={value}>
              {value} days
            </option>
          ))}
        </select>
      </header>

      <dl className="tiles">
        <div>
          <dt>Runs</dt>
          <dd>{runs.total}</dd>
        </div>
        <div>
          <dt>Passed</dt>
          <dd>{runs.byStatus.passed ?? 0}</dd>
        </div>
        <div>
          <dt>Mean run time</dt>
          <dd>{minutes(runs.meanMinutes)}</dd>
        </div>
        <div>
          <dt>Repairs per run</dt>
          <dd>{runs.meanRepairs ?? '–'}</dd>
        </div>
        <div>
          <dt>Waiting for a human</dt>
          <dd>{turnaround.waiting}</dd>
        </div>
        <div>
          <dt>Mean time to decide</dt>
          <dd>{minutes(turnaround.meanMinutes)}</dd>
        </div>
      </dl>

      <div className="columns">
        <div>
          <h3>Blocked by rule</h3>
          <Bars
            rows={metrics.denials.map((row) => ({ label: row.ruleId, count: row.count }))}
            empty="Nothing has been blocked in this window."
          />
        </div>
        <div>
          <h3>Why runs needed a human</h3>
          <Bars
            rows={metrics.escalations.map((row) => ({
              label: row.reason.replace(/_/g, ' '),
              count: row.count,
            }))}
            empty="No run was escalated."
          />
        </div>
      </div>

      <p className="hint">
        Independent review: {metrics.autoReview.pass} pass · {metrics.autoReview.revise} sent back ·{' '}
        {metrics.autoReview.fail} failed
        {metrics.autoReview.skipped > 0 && ` · ${metrics.autoReview.skipped} skipped (checks passed)`}.
        Slowest human decision: {minutes(turnaround.maxMinutes)}.
      </p>

      <UsageSummary usage={metrics.usage} />

      {metrics.repositories.length > 0 && (
        <table className="repo-table">
          <thead>
            <tr>
              <th>Repository</th>
              <th>Runs</th>
              <th>Passed</th>
              <th>Denials</th>
            </tr>
          </thead>
          <tbody>
            {metrics.repositories.map((repo) => (
              <tr key={repo.name}>
                <td>{repo.name}</td>
                <td>{repo.runs}</td>
                <td>{repo.passed}</td>
                <td>{repo.denials}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
