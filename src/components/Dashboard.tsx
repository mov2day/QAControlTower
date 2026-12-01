import { useEffect, useState, type CSSProperties } from 'react'
import { Link } from 'react-router'
import { api } from '../api'
import { useRuntimes } from '../hooks/useRuntimes'
import { hasUnpublishedChanges, repoPath } from '../lib/readiness'
import { RUNTIME_NAMES } from '../lib/runtimes'
import { elapsed } from '../lib/time'
import { Donut, outcomeSlices, RunsChart, Sparkline, Trend } from './charts'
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

const finishedCount = (byStatus: Record<string, number>) =>
  (byStatus.passed ?? 0) + (byStatus.failed ?? 0) + (byStatus.denied ?? 0)

/** Percent of finished runs that passed; null until something has finished, so no 0% is invented. */
const passRate = (passed: number, finished: number) => (finished > 0 ? (passed / finished) * 100 : null)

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
  name,
  runs: allRuns = [],
  bindings = [],
  loaded = true,
}: {
  name?: string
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

  const edited = bindings.filter(hasUnpublishedChanges)

  const needsAttention =
    attentionRuns.length +
    unpublished.length +
    edited.length +
    untrusted.length +
    untested.length +
    drift.length

  // Share of live repositories with nothing to fix: published, no unpublished edits, trusted, no drift.
  const live = bindings.filter((binding) => binding.status !== 'revoked')
  const driftIds = new Set(drift.map((item) => item.bindingId))
  const healthy = live.filter(
    (binding) =>
      binding.publishedAt &&
      binding.status === 'published' &&
      !hasUnpublishedChanges(binding) &&
      binding.lastDeployment?.verification.launch?.trust !== 'untrusted' &&
      !driftIds.has(binding.id),
  )
  const health = live.length ? Math.round((healthy.length / live.length) * 100) : null
  const firstWaiting = [...allRuns]
    .filter((run) => run.status === 'awaiting_review')
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))[0]
  const firstFix = edited[0] ?? unpublished[0] ?? bindings.find((binding) => driftIds.has(binding.id))
  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const summary: string[] = []
  if (waiting > 0) summary.push(`${waiting} ${waiting === 1 ? 'run is' : 'runs are'} waiting on you`)
  const fixes = edited.length + unpublished.length + driftIds.size
  if (fixes > 0)
    summary.push(`${fixes} ${fixes === 1 ? 'repository needs' : 'repositories need'} publishing or a fix`)

  return (
    <section className="dashboard" aria-label="Dashboard">
      <header className="page-head">
        <h2>Overview</h2>
        <p className="meta">What needs a person, what is running, and where policy is enforced.</p>
      </header>
      {loaded && (
        <section className="hero" aria-label="Today">
          <div className="hero-copy">
            <p className="hero-title">
              {greeting}
              {name ? `, ${name.split(' ')[0]}` : ''}
            </p>
            <p>
              {summary.length > 0
                ? `${summary.join(' and ')}. Everything else is enforcing.`
                : 'Nothing is waiting on you. Governed agents are running under their published policy.'}
            </p>
            <div className="hero-actions">
              {firstWaiting ? (
                <Link className="button primary" to={`/runs/${firstWaiting.id}`}>
                  Review the oldest waiting run
                </Link>
              ) : (
                <Link className="button primary" to="/runs">
                  See all runs
                </Link>
              )}
              {firstFix && (
                <Link className="button" to={repoPath.policy(firstFix.id)}>
                  Fix {firstFix.repositoryName}
                </Link>
              )}
            </div>
          </div>
          {health !== null && (
            <div
              className="ring"
              role="img"
              aria-label={`Governance health ${health}%: ${healthy.length} of ${live.length} repositories have nothing to fix`}
              style={{ '--pct': health } as CSSProperties}
            >
              <span>
                <b>{health}</b>
                <small>Health</small>
              </span>
            </div>
          )}
        </section>
      )}
      <section className="panel" aria-labelledby="attention-heading">
        <div className="panel-head">
          <div>
            <h3 id="attention-heading">
              Needs your attention
              {loaded && needsAttention > 0 && (
                <span className="change-count" aria-label={`${needsAttention} items`}>
                  {needsAttention}
                </span>
              )}
            </h3>
            <p>Runs waiting for a decision, policies that are not enforced, and runtime checks.</p>
          </div>
          <Link to="/runs">All runs →</Link>
        </div>
        {!loaded ? (
          <p className="hint">Loading attention items…</p>
        ) : needsAttention === 0 ? (
          <p className="hint">
            No runs await a decision, and no repositories are waiting for their first publish or a trust
            check.
          </p>
        ) : (
          <ul className="attention-list">
            {attentionRuns.map((run) => (
              <li key={run.id} className="has-age">
                <span
                  className={`age${Date.now() - Date.parse(run.startedAt) > 3_600_000 ? ' old' : ''}`}
                  title={`Started ${new Date(run.startedAt).toLocaleString()}`}
                >
                  {elapsed(run.startedAt)}
                  <small>open</small>
                </span>
                <Link to={`/runs/${run.id}`}>{run.task}</Link>
                <span>
                  {run.repositoryName} · {run.status.replace(/_/g, ' ')}
                </span>
              </li>
            ))}
            {unpublished.map((binding) => (
              <li key={binding.id}>
                <Link to={repoPath.setup(binding.id)}>{binding.repositoryName}</Link>
                <span>No policy is enforced yet. Set one up.</span>
              </li>
            ))}
            {edited.map((binding) => (
              <li key={`edited-${binding.id}`}>
                <Link to={repoPath.policy(binding.id)}>{binding.repositoryName}</Link>
                <span>Saved policy changes are not enforced until published</span>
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
                  <Link to={`/bindings/${binding.id}/policy/skills`}>{binding.repositoryName}</Link>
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
      {loaded && (
        <>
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
              <Trend now={runs.total} before={metrics.previous?.runs} />
              <Sparkline values={(metrics.daily ?? []).map((day) => day.runs)} />
            </div>
            <div>
              <dt>Passed</dt>
              <dd>{runs.byStatus.passed ?? 0}</dd>
              <Trend
                now={passRate(runs.byStatus.passed ?? 0, finishedCount(runs.byStatus))}
                before={
                  metrics.previous ? passRate(metrics.previous.passed, metrics.previous.finished) : null
                }
                unit=" pts"
              />
              <Sparkline values={(metrics.daily ?? []).map((day) => day.passed)} />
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

          {metrics.daily && (
            <div className="chart-row">
              <section className="card" aria-label="Runs per day">
                <h3>Runs per day</h3>
                <p className="hint">Last {metrics.windowDays} days, all repositories in this filter.</p>
                <RunsChart daily={metrics.daily} />
              </section>
              <section className="card" aria-label="Outcomes">
                <h3>Outcomes</h3>
                <p className="hint">Where this window's runs ended up.</p>
                <Donut slices={outcomeSlices(runs.byStatus)} />
              </section>
            </div>
          )}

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
