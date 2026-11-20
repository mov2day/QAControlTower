import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { api } from '../api'
import type { AuditFilter, AuditKind, AuditRecord, AuditVerificationReport, Binding } from '../types'

const KINDS: AuditKind[] = [
  'allow',
  'deny',
  'review',
  'approval',
  'revocation',
  'deploy',
  'system',
  'error',
  'alert',
  'scope',
  'usage',
  'budget',
  'runtime-version',
  'trust-change',
  'model-mismatch',
]
const PARAMS = [
  'actor',
  'bindingId',
  'runId',
  'runtime',
  'launchPath',
  'kind',
  'ruleId',
  'from',
  'to',
  'text',
] as const

const toIso = (local: string) => (local ? new Date(local).toISOString() : undefined)

function filterOf(params: URLSearchParams): AuditFilter {
  const get = (key: string) => params.get(key) || undefined
  return {
    actor: get('actor'),
    bindingId: get('bindingId'),
    runId: get('runId'),
    runtime: get('runtime') as AuditFilter['runtime'],
    launchPath: get('launchPath') as AuditFilter['launchPath'],
    kind: get('kind') as AuditKind | undefined,
    ruleId: get('ruleId'),
    from: toIso(params.get('from') ?? ''),
    to: toIso(params.get('to') ?? ''),
    text: get('text'),
  }
}

/** Verification summary for the whole durable log: what was checked, what is missing, and the head to compare against later. */
function Verification({ refreshKey }: { refreshKey: number }) {
  const [report, setReport] = useState<AuditVerificationReport | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    api
      .auditVerifyRange()
      .then((next) => {
        setReport(next)
        setFailed(false)
      })
      .catch(() => setFailed(true))
  }, [refreshKey])
  if (failed) return <p className="banner error">Verification could not run.</p>
  if (!report) return <p className="hint">Verifying the log…</p>
  return (
    <section className="audit-verification" aria-label="Audit verification">
      <p className={report.ok ? 'integrity ok' : 'integrity bad'} role="status">
        {report.ok
          ? `Chain verified: ${report.checked} of ${report.total} event(s) checked`
          : `Log was altered: ${report.problems[0]}`}
      </p>
      <ul className="hint">
        {report.unchained > 0 && (
          <li>{report.unchained} older event(s) predate hash chaining and cannot be verified.</li>
        )}
        {report.retentionBoundary && (
          <li>The log starts mid-chain: earlier history was trimmed before durable storage existed.</li>
        )}
        {report.missingRanges.map((range) => (
          <li key={range.fromSeq}>
            Entries {range.fromSeq}–{range.toSeq} are missing from storage.
          </li>
        ))}
        {report.head && (
          <li>
            Chain head: <code>{report.head.hash.slice(0, 16)}</code> (event {report.head.id}, #
            {report.head.seq}, {new Date(report.head.at).toLocaleString()}). Keep a copy outside this system:
            a hash chain cannot show that the newest events were deleted unless you can compare against a head
            you trusted earlier.
          </li>
        )}
      </ul>
    </section>
  )
}

export function AuditPage({ bindings }: { bindings: Binding[] }) {
  const [params, setParams] = useSearchParams()
  const [events, setEvents] = useState<AuditRecord[]>([])
  const [cursor, setCursor] = useState<number | null>(null)
  const [total, setTotal] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  const key = PARAMS.map((name) => params.get(name) ?? '').join('|')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const filter = useMemo(() => filterOf(params), [key])

  const load = useCallback(
    async (after: number | null, replace: boolean) => {
      const mine = ++generation.current
      setLoading(true)
      try {
        const page = await api.auditSearch(filter, after, 50)
        if (mine !== generation.current) return
        setEvents((current) => (replace ? page.events : [...current, ...page.events]))
        setCursor(page.nextCursor)
        setTotal(page.total)
        setError(null)
      } catch (caught) {
        if (mine === generation.current) setError(caught instanceof Error ? caught.message : 'Search failed.')
      } finally {
        if (mine === generation.current) setLoading(false)
      }
    },
    [filter],
  )

  useEffect(() => {
    void load(null, true)
  }, [load])

  const set = (name: (typeof PARAMS)[number], value: string) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        if (value) next.set(name, value)
        else next.delete(name)
        return next
      },
      { replace: true },
    )

  const field = (name: (typeof PARAMS)[number]) => params.get(name) ?? ''

  return (
    <div className="audit-page">
      <header className="page-head">
        <h2>Audit</h2>
        <p className="meta">
          The full durable log, not just the recent activity feed. Filters are in the address, so a filtered
          view can be shared.
        </p>
      </header>
      <Verification refreshKey={total ?? 0} />
      <form className="trace-filters" onSubmit={(event) => event.preventDefault()} aria-label="Audit filters">
        <label>
          Actor
          <input
            value={field('actor')}
            onChange={(event) => set('actor', event.target.value)}
            placeholder="e.g. alice (owner)"
          />
        </label>
        <label>
          Repository
          <select value={field('bindingId')} onChange={(event) => set('bindingId', event.target.value)}>
            <option value="">Any repository</option>
            {bindings.map((binding) => (
              <option key={binding.id} value={binding.id}>
                {binding.repositoryName}
              </option>
            ))}
          </select>
        </label>
        <label>
          Run
          <input
            value={field('runId')}
            onChange={(event) => set('runId', event.target.value)}
            placeholder="run_…"
          />
        </label>
        <label>
          Runtime
          <select value={field('runtime')} onChange={(event) => set('runtime', event.target.value)}>
            <option value="">Any runtime</option>
            <option value="opencode">OpenCode</option>
            <option value="claude-code">Claude Code</option>
            <option value="codex">Codex</option>
            <option value="unknown">Runtime not recorded</option>
          </select>
        </label>
        <label>
          Launch path
          <select value={field('launchPath')} onChange={(event) => set('launchPath', event.target.value)}>
            <option value="">Any launch path</option>
            <option value="tower">Tower-driven</option>
            <option value="manual">Started by a person</option>
            <option value="unknown">Launch path not recorded</option>
          </select>
        </label>
        <label>
          Action
          <select value={field('kind')} onChange={(event) => set('kind', event.target.value)}>
            <option value="">Any action</option>
            {KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {kind}
              </option>
            ))}
          </select>
        </label>
        <label>
          Rule
          <input
            value={field('ruleId')}
            onChange={(event) => set('ruleId', event.target.value)}
            placeholder="e.g. PATH-DENIED"
          />
        </label>
        <label>
          From
          <input
            type="datetime-local"
            value={field('from')}
            onChange={(event) => set('from', event.target.value)}
          />
        </label>
        <label>
          To
          <input
            type="datetime-local"
            value={field('to')}
            onChange={(event) => set('to', event.target.value)}
          />
        </label>
        <label>
          Text
          <input
            type="search"
            value={field('text')}
            onChange={(event) => set('text', event.target.value)}
            placeholder="title or detail"
          />
        </label>
      </form>
      <p className="hint">
        Runtime and launch path come from the associated run. Events without a recorded run context appear
        under “not recorded.”
      </p>

      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}
      <p className="hint" role="status">
        {loading && events.length === 0 ? 'Searching…' : `${total ?? 0} matching event(s)`}
      </p>
      <ul className="audit-results">
        {events.map((entry) => (
          <li key={entry.id} className={entry.kind}>
            <span className="when">{new Date(entry.at).toLocaleString()}</span>
            <strong>{entry.title}</strong> <span className={`kind ${entry.kind}`}>{entry.kind}</span>
            {entry.actor && <span className="actor"> by {entry.actor}</span>}
            {entry.detail && <p>{entry.detail}</p>}
            <p className="meta">
              {entry.ruleId && <code>{entry.ruleId}</code>}{' '}
              {entry.runId && (
                <Link to={`/runs/${entry.runId}${entry.attemptId ? `?attempt=${entry.attemptId}` : ''}`}>
                  Open run {entry.runId}
                </Link>
              )}{' '}
              <span>#{entry.seq}</span>
            </p>
          </li>
        ))}
        {!loading && events.length === 0 && !error && (
          <li className="empty">No events match these filters.</li>
        )}
      </ul>
      {cursor !== null && (
        <button type="button" disabled={loading} onClick={() => void load(cursor, false)}>
          Load older events
        </button>
      )}
    </div>
  )
}
