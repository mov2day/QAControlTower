import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api } from '../api'
import { useRuntimes } from '../hooks/useRuntimes'
import { RUNTIME_NAMES } from '../lib/runtimes'
import type { Binding, Metrics, Run } from '../types'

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
  const groups = usage.unattributedByRuntime
  const manual = groups?.length ? (
    <div className="hint" data-testid="usage-manual">
      <p>Usage not linked to a Tower run, by configured runtime:</p>
      <ul>
        {groups.map((group) => (
          <li key={group.runtime}>
            {group.runtime === 'unknown' ? 'Unknown runtime' : RUNTIME_NAMES[group.runtime]}:{' '}
            {compact(group.tokens)} tokens across {group.sessions} session(s).
          </li>
        ))}
      </ul>
      <p>
        This can include manual sessions and events awaiting attribution. Unobserved usage is not counted.
      </p>
    </div>
  ) : usage.manual && usage.manual.tokens > 0 ? (
    <p className="hint" data-testid="usage-manual">
      Usage not linked to a Tower run: {compact(usage.manual.tokens)} tokens across {usage.manual.sessions}{' '}
      session(s). This can include events awaiting attribution; unobserved usage is not counted.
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
export function Dashboard({
  runs: allRuns = [],
  bindings = [],
  loaded = true,
}: {
  runs?: Run[]
  bindings?: Binding[]
  loaded?: boolean
}) {
  const [days, setDays] = useState(30)
  const [runtime, setRuntime] = useState('')
  const [launchPath, setLaunchPath] = useState('')
  const [metricsLoading, setMetricsLoading] = useState(true)
  const [metricsError, setMetricsError] = useState(false)
  const [metrics, setMetrics] = useState<Metrics | null>(null)
  const { data: runtimes } = useRuntimes()
  const [drift, setDrift] = useState<Array<{ bindingId: string; names: string[]; unavailable: boolean }>>([])
  const skillChecks = JSON.stringify(
    bindings
      .filter((binding) => binding.status !== 'revoked' && (binding.lastDeployment?.skills?.length ?? 0) > 0)
      .map((binding) => ({
        id: binding.id,
        path: binding.repositoryPath,
        deployed: binding.lastDeployment!.skills!,
      })),
  )

  useEffect(() => {
    let live = true
    const checks = JSON.parse(skillChecks) as Array<{
      id: string
      path: string
      deployed: Array<{ id: string; hash: string }>
    }>
    const load = async () => {
      const results = await Promise.all(
        checks.map(async (check) => {
          try {
            const skills = await api.skills(check.path)
            const names = check.deployed
              .filter(
                (deployed) =>
                  !skills.some((skill) => skill.id === deployed.id && skill.hash === deployed.hash),
              )
              .map((deployed) => deployed.id)
            return { bindingId: check.id, names, unavailable: false }
          } catch {
            return { bindingId: check.id, names: [], unavailable: true }
          }
        }),
      )
      if (live) setDrift(results.filter((item) => item.unavailable || item.names.length > 0))
    }
    void load()
    const timer = setInterval(load, 30_000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [skillChecks])

  useEffect(() => {
    let live = true
    setMetricsLoading(true)
    setMetricsError(false)
    const load = () =>
      api
        .metrics(days, {
          ...(runtime ? { runtime } : {}),
          ...(launchPath ? { launchPath } : {}),
        })
        .then((next) => {
          if (live) {
            setMetrics(next)
            setMetricsLoading(false)
            setMetricsError(false)
          }
        })
        .catch(() => {
          if (live) {
            setMetricsLoading(false)
            setMetricsError(true)
          }
        })
    void load()
    const timer = setInterval(load, 10_000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [days, runtime, launchPath])

  const attentionRuns = allRuns.filter((run) =>
    ['awaiting_review', 'paused', 'recovery_required'].includes(run.status),
  )
  const governed = bindings.filter((binding) => binding.publishedAt && binding.status === 'published')
  const active = allRuns.filter((run) => run.status === 'pending' || run.status === 'running').length
  const waiting = allRuns.filter((run) => run.status === 'awaiting_review').length
  const passed = allRuns.filter((run) => run.status === 'passed').length
  const unpublished = bindings.filter((binding) => !binding.publishedAt && binding.status !== 'revoked')
  const untrusted = bindings.filter(
    (binding) =>
      binding.status !== 'revoked' && binding.lastDeployment?.verification.launch?.trust === 'untrusted',
  )
  const untested = bindings.filter((binding) => {
    const runtime = (runtimes?.runtimes ?? []).find((item) => item.id === (binding.runtime ?? 'opencode'))
    return runtime?.version?.status === 'untested' || runtime?.version?.status === 'below-minimum'
  })

  const needsAttention =
    attentionRuns.length + unpublished.length + untrusted.length + untested.length + drift.length

  return (
    <section className="dashboard" aria-label="Dashboard">
      <header className="page-head hero">
        <p className="eyebrow">Workspace overview</p>
        <h2>A clear view of the work.</h2>
        <p className="meta">See what needs a person, what is running, and where governance stands.</p>
      </header>
      {loaded && (
        <>
          <div className={`overview-band${needsAttention > 0 ? ' warn' : ''}`}>
            <span className="overview-band-icon" aria-hidden="true">
              {needsAttention > 0 ? '!' : '✳'}
            </span>
            <div>
              <b>
                {needsAttention > 0
                  ? `${needsAttention} ${needsAttention === 1 ? 'item needs' : 'items need'} a person`
                  : 'Nothing is waiting on you'}
              </b>
              <small>
                {governed.length === 0
                  ? 'No repository is governed yet. Choose one from the sidebar to begin.'
                  : `${governed.length} ${governed.length === 1 ? 'repository has' : 'repositories have'} a published policy.`}
              </small>
            </div>
            <Link to="/runs">View all runs →</Link>
          </div>
          <ul className="stat-grid" aria-label="Summary">
            <li className="stat">
              <span>Runs in progress</span>
              <strong>{active}</strong>
              <small>{active === 1 ? '1 run is' : `${active} runs are`} underway</small>
            </li>
            <li className={`stat${waiting > 0 ? ' warn' : ''}`}>
              <span>Waiting for review</span>
              <strong>{waiting}</strong>
              <small>{waiting > 0 ? 'Human decision needed' : 'No decisions pending'}</small>
            </li>
            <li className="stat">
              <span>Passed runs</span>
              <strong>{passed}</strong>
              <small>Across all repositories</small>
            </li>
            <li className="stat">
              <span>Governed repositories</span>
              <strong>{governed.length}</strong>
              <small>Policy published</small>
            </li>
          </ul>
        </>
      )}
      <section className="panel" aria-labelledby="attention-heading">
        <div className="panel-head">
          <div>
            <h3 id="attention-heading">Needs your attention</h3>
            <p>Review waiting work, unpublished policies, and runtime checks.</p>
          </div>
          <Link to="/runs">All runs →</Link>
        </div>
        {!loaded ? (
          <p className="hint">Loading attention items…</p>
        ) : attentionRuns.length === 0 &&
          unpublished.length === 0 &&
          untrusted.length === 0 &&
          untested.length === 0 &&
          drift.length === 0 ? (
          <p className="hint">
            No runs await a decision, and no repositories are waiting for their first publish or a trust
            check.
          </p>
        ) : (
          <ul className="attention-list">
            {attentionRuns.map((run) => (
              <li key={run.id}>
                <Link to={`/runs/${run.id}`}>{run.task}</Link>
                <span>
                  {run.repositoryName} · {run.status.replace(/_/g, ' ')}
                </span>
              </li>
            ))}
            {unpublished.map((binding) => (
              <li key={binding.id}>
                <Link to={`/bindings/${binding.id}`}>{binding.repositoryName}</Link>
                <span>Policy has not been published</span>
              </li>
            ))}
            {untrusted.map((binding) => (
              <li key={`trust-${binding.id}`}>
                <Link to={`/bindings/${binding.id}`}>{binding.repositoryName}</Link>
                <span>Codex project was untrusted in the Tower home at the last publish check</span>
              </li>
            ))}
            {untested.map((binding) => (
              <li key={`version-${binding.id}`}>
                <Link to={`/bindings/${binding.id}`}>{binding.repositoryName}</Link>
                <span>{RUNTIME_NAMES[binding.runtime ?? 'opencode']} version needs attention</span>
              </li>
            ))}
            {drift.map((item) => {
              const binding = bindings.find((candidate) => candidate.id === item.bindingId)
              return binding ? (
                <li key={`drift-${binding.id}`}>
                  <Link to={`/bindings/${binding.id}?tab=skills`}>{binding.repositoryName}</Link>
                  <span>
                    {item.unavailable
                      ? 'Could not check published skills'
                      : `Published skill changed: ${item.names.join(', ')}`}
                  </span>
                </li>
              ) : null
            })}
          </ul>
        )}
      </section>
      {metrics &&
        (metrics.runs.total > 0 || (metrics.usage.manual?.tokens ?? 0) > 0 || runtime || launchPath) && (
          <DashboardMetrics
            metrics={metrics}
            days={days}
            setDays={setDays}
            runtime={runtime}
            setRuntime={setRuntime}
            launchPath={launchPath}
            setLaunchPath={setLaunchPath}
            loading={metricsLoading}
            error={metricsError}
          />
        )}
    </section>
  )
}

function DashboardMetrics({
  metrics,
  days,
  setDays,
  runtime,
  setRuntime,
  launchPath,
  setLaunchPath,
  loading,
  error,
}: {
  metrics: Metrics
  days: number
  setDays: (value: number) => void
  runtime: string
  setRuntime: (value: string) => void
  launchPath: string
  setLaunchPath: (value: string) => void
  loading: boolean
  error: boolean
}) {
  const { runs, reviewTurnaround: turnaround } = metrics
  return (
    <div>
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
        <select
          aria-label="Dashboard runtime"
          value={runtime}
          onChange={(event) => setRuntime(event.target.value)}
        >
          <option value="">All runtimes</option>
          <option value="opencode">OpenCode</option>
          <option value="claude-code">Claude Code</option>
          <option value="codex">Codex</option>
          <option value="unknown">Runtime not recorded</option>
        </select>
        <select
          aria-label="Dashboard launch path"
          value={launchPath}
          onChange={(event) => setLaunchPath(event.target.value)}
        >
          <option value="">All launch paths</option>
          <option value="tower">Tower-driven</option>
          <option value="manual">Started by a person</option>
          <option value="unknown">Launch path not recorded</option>
        </select>
      </header>
      {error ? (
        <p className="banner error" role="alert">
          Could not load metrics for these filters. The Tower will retry.
        </p>
      ) : loading ? (
        <p className="hint" role="status">
          Updating metrics…
        </p>
      ) : (
        <>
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
        </>
      )}
    </div>
  )
}
