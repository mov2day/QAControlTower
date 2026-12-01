import { useCallback, useEffect, useMemo, useState } from 'react'
import { RUNTIME_NAMES } from '../../lib/runtimes'
import { Link, useParams, useSearchParams } from 'react-router'
import { api } from '../../api'
import { useRunDetail, useRunEvents } from '../../hooks/useRunInspector'
import { attemptsOf, formatDuration, incompleteCallIds, STAGE_LABEL } from '../../lib/trace'
import {
  isActiveRun,
  type Role,
  type Run,
  type RunAttemptsResponse,
  type TraceEvent,
  type TraceFilter,
} from '../../types'
import { AttemptsPanel } from './AttemptsPanel'
import { CoveragePanel } from './CoveragePanel'
import { EvidencePanel } from './EvidencePanel'
import { LedgerPanel } from './LedgerPanel'
import { EventDetails } from './EventDetails'
import { RunControls } from './RunControls'
import { RunModels } from './RunModels'
import { SnapshotPanel } from './SnapshotPanel'
import { TraceTimeline, type FilterState } from './TraceTimeline'

const FLAGS = ['attention'] as const

function readFilters(params: URLSearchParams): FilterState {
  const text = (key: string) => params.get(key) ?? ''
  return {
    stage: text('stage'),
    attempt: text('attempt'),
    agent: text('agent'),
    category: text('category'),
    status: text('status'),
    from: text('from'),
    to: text('to'),
    q: text('q'),
    attention: params.get(FLAGS[0]) === '1',
    follow: params.get('follow') === '1',
    group: params.get('group') !== '0',
  }
}

const toIso = (local: string) => (local ? new Date(local).toISOString() : undefined)

interface Props {
  role: Role
  onChanged?: () => void
  onSignOut?: (reason?: string) => void
}

const STEP_STATE: Record<string, 'done' | 'current' | 'bad' | 'todo'> = {
  passed: 'done',
  running: 'current',
  awaiting_review: 'current',
  failed: 'bad',
}

/** Where the run is in its pipeline, one dot per stage; the state is also spelled out for screen readers. */
export function StageStepper({ stages }: { stages: Run['stages'] }) {
  if (stages.length === 0) return null
  return (
    <ol className="stepper" aria-label="Pipeline progress">
      {stages.map((stage, index) => {
        const state = STEP_STATE[stage.status] ?? 'todo'
        return (
          <li
            key={stage.stage}
            className={`step ${state}`}
            aria-current={state === 'current' ? 'step' : undefined}
          >
            <span aria-hidden="true">{state === 'done' ? '✓' : state === 'bad' ? '✕' : index + 1}</span>
            {STAGE_LABEL[stage.stage]}
            <small className="sr-only"> {stage.status.replace(/_/g, ' ')}</small>
          </li>
        )
      })}
    </ol>
  )
}

export function RunInspector({ role, onChanged, onSignOut }: Props) {
  const { runId = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const { detail, connection, missing, refresh } = useRunDetail(runId, onSignOut)
  const [archived, setArchived] = useState<RunAttemptsResponse | null>(null)
  const [actor, setActor] = useState<string | null>(null)
  const [tab, setTab] = useState<'attempts' | 'ledger' | 'evidence' | 'snapshot' | 'coverage'>('attempts')
  const [pinned, setPinned] = useState<TraceEvent | null>(null)

  const filters = readFilters(params)
  const selectedId = params.get('event')
  const run = detail?.run ?? null
  const live = run ? isActiveRun(run) : false

  const attemptKey = run
    ? `${run.status}:${run.stages.map((s) => `${s.attemptId}${s.status}`).join(',')}:${run.attempts?.length ?? 0}`
    : ''
  useEffect(() => {
    if (!runId) return
    api
      .runAttempts(runId)
      .then(setArchived)
      .catch(() => undefined)
  }, [runId, attemptKey])

  useEffect(() => {
    if (!runId) return
    api
      .auditSearch({ runId, text: 'Run accepted' }, null, 1)
      .then((page) => setActor(page.events[0]?.actor ?? null))
      .catch(() => undefined)
  }, [runId])

  const attempts = useMemo(() => (run ? attemptsOf(run, archived?.attempts ?? []) : []), [run, archived])

  const serverFilter: TraceFilter = useMemo(() => {
    const stageIds = filters.stage
      ? attempts.filter((attempt) => attempt.stage === filters.stage).map((attempt) => attempt.id)
      : []
    return {
      attemptId: filters.attempt || (stageIds.length ? stageIds.join(',') : undefined),
      category: (filters.category || undefined) as TraceFilter['category'],
      status: (filters.status || undefined) as TraceFilter['status'],
      agentId: filters.agent || undefined,
      sessionId: params.get('session') || undefined,
      from: toIso(filters.from),
      to: toIso(filters.to),
      text: filters.q || undefined,
      attention: filters.attention || undefined,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, attempts])

  const stream = useRunEvents(runId, serverFilter, true)
  const incomplete = useMemo(() => incompleteCallIds(detail?.coverage ?? null), [detail])
  const agents = useMemo(
    () => [...new Set(stream.events.map((event) => event.agentId).filter((id): id is string => Boolean(id)))],
    [stream.events],
  )

  const update = useCallback(
    (changes: Record<string, string | null>) => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current)
          for (const [key, value] of Object.entries(changes)) {
            if (value === null || value === '') next.delete(key)
            else next.set(key, value)
          }
          return next
        },
        { replace: true },
      )
    },
    [setParams],
  )

  const onFilters = (changes: Partial<FilterState>) => {
    const mapped: Record<string, string | null> = {}
    for (const [key, value] of Object.entries(changes)) {
      if (typeof value === 'boolean') {
        // Defaults (grouping on, the rest off) stay out of the URL.
        const isDefault = key === 'group' ? value : !value
        mapped[key] = isDefault ? null : key === 'group' ? '0' : '1'
      } else mapped[key] = value
    }
    update(mapped)
  }

  useEffect(() => {
    if (!selectedId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') update({ event: null })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedId, update])

  // A deep link may name an event outside what has loaded yet; fetch it so its details always show.
  const loaded = stream.events.find((event) => event.eventId === selectedId) ?? null
  useEffect(() => {
    if (!selectedId || loaded) {
      setPinned(null)
      return
    }
    let cancelled = false
    api
      .runEvent(runId, selectedId)
      .then((event) => !cancelled && setPinned(event))
      .catch(() => !cancelled && setPinned(null))
    return () => {
      cancelled = true
    }
  }, [runId, selectedId, loaded])

  const selected = loaded ?? pinned
  const related = selected
    ? stream.events.filter(
        (event) =>
          event.eventId !== selected.eventId &&
          ((selected.callId !== null && event.callId === selected.callId) ||
            event.eventId === selected.parentEventId ||
            event.parentEventId === selected.eventId),
      )
    : []

  if (missing) {
    return (
      <div className="inspector">
        <p className="empty">Run {runId} was not found. It may have been removed, or the link is wrong.</p>
        <Link to="/">Back to the dashboard</Link>
      </div>
    )
  }
  if (!detail || !run) {
    return (
      <div className="inspector">
        {connection.error ? (
          <p className="banner error" role="alert">
            {connection.error}
          </p>
        ) : (
          <p className="hint">Loading run…</p>
        )}
      </div>
    )
  }

  const current = run.stages.find((stage) => ['running', 'awaiting_review', 'failed'].includes(stage.status))
  const waiting = run.stages.some((stage) => stage.status === 'awaiting_review')
  const lastEnd = run.endedAt ? Date.parse(run.endedAt) : Date.now()
  const elapsed = Math.max(0, Math.round((lastEnd - Date.parse(run.startedAt)) / 1000))

  return (
    <div className="inspector">
      <header className="inspector-head">
        <div>
          <p className="crumbs">
            <Link to={`/bindings/${run.bindingId}`}>{run.repositoryName}</Link> / run
          </p>
          <h2>{run.task}</h2>
          <p className="meta">
            {run.id} · started by {actor ?? 'not recorded'} · {new Date(run.startedAt).toLocaleString()}
          </p>
          <p className="meta runtime-line">
            {run.launch
              ? `${RUNTIME_NAMES[run.launch.runtime]} ${run.launch.version ?? '(version unknown)'} · ${
                  run.launch.launchPath === 'tower' ? 'Tower-driven' : 'started by a person'
                } · ${run.launch.platform}/${run.launch.arch}`
              : 'Runtime not recorded for this run'}
          </p>
          <RunModels stages={run.stages} />
        </div>
        <div className="row">
          <span className={`badge ${run.status}`}>{run.status.replace(/_/g, ' ')}</span>
          <button type="button" onClick={() => void api.downloadEvidence(run.id, 'markdown')}>
            Evidence (.md)
          </button>
          <button type="button" onClick={() => void api.downloadEvidence(run.id, 'json')}>
            Evidence (.json)
          </button>
          {detail.inspector && (
            <button
              type="button"
              title="Full record with hashes, audit chain, coverage and artifact manifest"
              onClick={() => void api.downloadEvidence(run.id, 'v2')}
            >
              Verifiable export (v2)
            </button>
          )}
        </div>
      </header>

      {connection.failures > 0 && (
        <p className="banner error" role="alert">
          Disconnected from the Tower ({connection.error}). Showing the last known state; retrying.
        </p>
      )}
      {run.escalation && (
        <div className="banner warn" role="status">
          <strong>Escalated: {run.escalation.reason.replace(/_/g, ' ')}.</strong> {run.escalation.detail}
        </div>
      )}

      {waiting && (
        <div className="inspector-decision-bar" role="status">
          <span>A stage is waiting for your decision.</span>
          <a href="#run-decision-controls">Review decision</a>
        </div>
      )}

      <StageStepper stages={run.stages} />

      <div className="inspector-grid">
        <aside className="decision" id="run-decision-controls" aria-label="Decision and controls">
          <RunControls
            run={run}
            role={role}
            onChanged={async () => {
              await refresh()
              onChanged?.()
            }}
          />
        </aside>
        <div className="inspector-main">
          <section className="overview" aria-label="Run overview">
            <dl>
              <div>
                <dt>Outcome</dt>
                <dd>{run.status.replace(/_/g, ' ')}</dd>
              </div>
              <div>
                <dt>Current stage</dt>
                <dd>{current ? STAGE_LABEL[current.stage] : live ? 'between stages' : 'finished'}</dd>
              </div>
              <div>
                <dt>Elapsed</dt>
                <dd>{formatDuration(elapsed)}</dd>
              </div>
              <div>
                <dt>Policy</dt>
                <dd>
                  v{run.policyVersion}{' '}
                  {run.snapshot ? (
                    <code>{run.snapshot.hash.slice(0, 12)}</code>
                  ) : (
                    <span className="badge warn">snapshot unavailable</span>
                  )}
                </dd>
              </div>
              <div>
                <dt>Review</dt>
                <dd>
                  {waiting
                    ? 'waiting for a person'
                    : run.stages.some((s) => s.review)
                      ? 'decided'
                      : 'no human review needed'}
                </dd>
              </div>
              <div>
                <dt>Evidence</dt>
                <dd>
                  {detail.events ?? 0} event(s)
                  {detail.coverage && detail.coverage.incompleteCalls.length > 0 && (
                    <span className="badge warn">{detail.coverage.incompleteCalls.length} incomplete</span>
                  )}
                </dd>
              </div>
            </dl>
          </section>

          <nav className="inspector-stage-rail" aria-label="Filter by stage">
            <button
              type="button"
              aria-pressed={!filters.stage}
              onClick={() => onFilters({ stage: '', attempt: '' })}
            >
              All stages
            </button>
            {run.stages.map((stage) => (
              <button
                key={stage.stage}
                type="button"
                aria-label={`Filter to ${STAGE_LABEL[stage.stage]} stage`}
                aria-pressed={filters.stage === stage.stage}
                onClick={() =>
                  onFilters({ stage: filters.stage === stage.stage ? '' : stage.stage, attempt: '' })
                }
              >
                {STAGE_LABEL[stage.stage]} <span>{stage.status.replace(/_/g, ' ')}</span>
              </button>
            ))}
          </nav>

          <div className="inspector-body">
            {params.get('session') && (
              <p className="banner warn session-filter">
                Showing only session <code>{params.get('session')}</code>.{' '}
                <button type="button" className="link" onClick={() => update({ session: null })}>
                  Show all sessions
                </button>
              </p>
            )}
            <TraceTimeline
              stream={stream}
              attempts={attempts}
              filters={filters}
              onFilters={onFilters}
              incomplete={incomplete}
              selectedId={selectedId}
              onSelect={(eventId) => update({ event: eventId })}
              live={live}
              agents={agents}
            />
            {selectedId && (
              <aside className="inspector-side" aria-label="Selected event">
                <button
                  type="button"
                  className="inspector-side-close"
                  onClick={() => update({ event: null })}
                >
                  Close event details
                </button>
                {selected ? (
                  <EventDetails
                    event={selected}
                    related={related}
                    incomplete={selected.callId !== null && incomplete.has(selected.callId)}
                    onSelect={(eventId) => update({ event: eventId })}
                    onFilterSession={(sessionId) => update({ session: sessionId })}
                  />
                ) : selectedId ? (
                  <p className="banner warn" role="status">
                    Event {selectedId} was not found in this run.
                  </p>
                ) : null}
              </aside>
            )}
          </div>

          <div className="page-tabs" role="tablist" aria-label="Run records">
            {(
              [
                ['attempts', 'Attempts'],
                ['ledger', 'Usage and ledger'],
                ['evidence', 'Test evidence'],
                ['snapshot', 'Policy snapshot'],
                ['coverage', 'Evidence coverage'],
              ] as const
            ).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
                {label}
              </button>
            ))}
          </div>
          <div role="tabpanel">
            {tab === 'evidence' && (
              <EvidencePanel runId={run.id} role={role} attempts={attempts} refreshKey={attemptKey} />
            )}
            {tab === 'attempts' && <AttemptsPanel runId={run.id} refreshKey={attemptKey} />}
            {tab === 'ledger' && <LedgerPanel runId={run.id} refreshKey={attemptKey} />}
            {tab === 'snapshot' && <SnapshotPanel runId={run.id} />}
            {tab === 'coverage' && <CoveragePanel detail={detail} />}
          </div>
        </div>
      </div>
    </div>
  )
}
