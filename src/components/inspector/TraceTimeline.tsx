import { useEffect, useRef } from 'react'
import { TRACE_CATEGORIES, TRACE_STATUSES, type TraceEvent } from '../../types'
import {
  CATEGORY_LABEL,
  STATUS_LABEL,
  clock,
  exitText,
  groupByAttempt,
  receiptDelaySeconds,
  toneOf,
  type AttemptInfo,
} from '../../lib/trace'
import type { Connection, EventStream } from '../../hooks/useRunInspector'
import { STALE_AFTER_MS } from '../../hooks/useRunInspector'

export interface FilterState {
  stage: string
  attempt: string
  agent: string
  category: string
  status: string
  from: string
  to: string
  q: string
  attention: boolean
  follow: boolean
  group: boolean
}

interface Props {
  stream: EventStream
  attempts: AttemptInfo[]
  filters: FilterState
  onFilters: (changes: Partial<FilterState>) => void
  incomplete: Set<string>
  selectedId: string | null
  onSelect: (eventId: string) => void
  /** Whether the run can still produce events. */
  live: boolean
  agents: string[]
}

const staleText = (connection: Connection, live: boolean, now: number) => {
  if (connection.failures > 0)
    return { tone: 'bad', text: `Disconnected — retrying. ${connection.error ?? ''}`.trim() }
  if (live && connection.lastOkAt && now - connection.lastOkAt > STALE_AFTER_MS)
    return { tone: 'warn', text: 'Stale — no recent update from the Tower.' }
  return live
    ? { tone: 'ok', text: 'Live' }
    : { tone: 'neutral', text: 'Run finished — late evidence can still arrive.' }
}

function Row({
  event,
  selected,
  incompleteCall,
  indent,
  onSelect,
  registerRef,
}: {
  event: TraceEvent
  selected: boolean
  incompleteCall: boolean
  indent: boolean
  onSelect: (id: string) => void
  registerRef: (id: string, node: HTMLButtonElement | null) => void
}) {
  const tone = toneOf(event)
  const exit = exitText(event)
  const delay = receiptDelaySeconds(event)
  return (
    <li className={`trace-row ${tone}${indent ? ' child' : ''}`}>
      <button
        type="button"
        role="option"
        aria-selected={selected}
        tabIndex={selected ? 0 : -1}
        ref={(node) => registerRef(event.eventId, node)}
        onClick={() => onSelect(event.eventId)}
      >
        <span className="when">{clock(event.sourceTime)}</span>
        <span className="cat">{CATEGORY_LABEL[event.category]}</span>
        <span className="what">{event.summary}</span>
        {event.target && <code className="target">{event.target}</code>}
        <span className={`badge ${tone}`}>{STATUS_LABEL[event.status]}</span>
        {exit && (
          <span className={`exit ${event.exitCode === 0 ? 'ok' : event.exitCode === null ? 'warn' : 'bad'}`}>
            {exit}
          </span>
        )}
        {incompleteCall && event.status !== 'denied' && <span className="badge warn">incomplete</span>}
        {delay > 5 && <span className="badge neutral">delayed</span>}
        {event.unresolved && <span className="badge neutral">unclaimed</span>}
      </button>
    </li>
  )
}

export function TraceTimeline({
  stream,
  attempts,
  filters,
  onFilters,
  incomplete,
  selectedId,
  onSelect,
  live,
  agents,
}: Props) {
  const rows = useRef(new Map<string, HTMLButtonElement>())
  const list = useRef<HTMLDivElement>(null)
  const stages = [...new Set(attempts.map((attempt) => attempt.stage))]
  const status = staleText(stream.connection, live, Date.now())

  // Following the live tail is an explicit choice; otherwise new events never move the view.
  useEffect(() => {
    if (!filters.follow) return
    const last = list.current?.querySelector('li:last-child')
    if (last && 'scrollIntoView' in last) (last as HTMLElement).scrollIntoView({ block: 'nearest' })
  }, [stream.events.length, filters.follow])

  const flat = stream.events
  // With nothing selected, the first row is the one in the tab order, so it is where movement starts.
  const firstFocusable =
    selectedId && flat.some((event) => event.eventId === selectedId) ? selectedId : flat[0]?.eventId
  const move = (from: string | null, delta: number | 'start' | 'end') => {
    if (flat.length === 0) return
    const index = from ? flat.findIndex((event) => event.eventId === from) : -1
    const next =
      delta === 'start'
        ? 0
        : delta === 'end'
          ? flat.length - 1
          : Math.max(0, Math.min(flat.length - 1, index + delta))
    const target = flat[next]
    onSelect(target.eventId)
    rows.current.get(target.eventId)?.focus()
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    const keys: Record<string, number | 'start' | 'end'> = {
      ArrowDown: 1,
      j: 1,
      ArrowUp: -1,
      k: -1,
      Home: 'start',
      End: 'end',
    }
    const delta = keys[event.key]
    if (
      delta === undefined ||
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLSelectElement
    )
      return
    event.preventDefault()
    move(firstFocusable ?? null, delta)
  }

  const registerRef = (id: string, node: HTMLButtonElement | null) => {
    if (node) rows.current.set(id, node)
    else rows.current.delete(id)
  }

  const groups = filters.group
    ? groupByAttempt(flat, attempts)
    : [{ key: 'all', label: 'Chronological', subtitle: null, events: flat }]

  return (
    <section className="trace-timeline" aria-label="Trace timeline">
      <div className="trace-chips" role="group" aria-label="Quick event filters">
        {[
          ['', 'All events'],
          ['policy', 'Policy decisions'],
          ['tool', 'Tool calls'],
          ['command', 'Commands'],
        ].map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={filters.category === value}
            onClick={() => onFilters({ category: value })}
          >
            {label}
          </button>
        ))}
      </div>
      <form
        className="trace-filters"
        onSubmit={(event) => event.preventDefault()}
        aria-label="Timeline filters"
      >
        <details className="trace-advanced">
          <summary>More filters</summary>
          <div className="trace-advanced-fields">
            <label>
              Stage
              <select
                value={filters.stage}
                onChange={(event) => onFilters({ stage: event.target.value, attempt: '' })}
              >
                <option value="">All stages</option>
                {stages.map((stage) => (
                  <option key={stage} value={stage}>
                    {stage}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Attempt
              <select
                value={filters.attempt}
                onChange={(event) => onFilters({ attempt: event.target.value })}
              >
                <option value="">All attempts</option>
                {attempts
                  .filter((attempt) => !filters.stage || attempt.stage === filters.stage)
                  .map((attempt) => (
                    <option key={attempt.id} value={attempt.id}>
                      {attempt.label} ({attempt.cause.replace(/_/g, ' ')})
                      {attempt.current ? ' — current' : ''}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Agent
              <select value={filters.agent} onChange={(event) => onFilters({ agent: event.target.value })}>
                <option value="">Any agent</option>
                {agents.map((agent) => (
                  <option key={agent} value={agent}>
                    {agent}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Event type
              <select
                value={filters.category}
                onChange={(event) => onFilters({ category: event.target.value })}
              >
                <option value="">Any type</option>
                {TRACE_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {CATEGORY_LABEL[category]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Outcome
              <select value={filters.status} onChange={(event) => onFilters({ status: event.target.value })}>
                <option value="">Any outcome</option>
                {TRACE_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {STATUS_LABEL[value]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              From
              <input
                type="datetime-local"
                value={filters.from}
                onChange={(event) => onFilters({ from: event.target.value })}
              />
            </label>
            <label>
              To
              <input
                type="datetime-local"
                value={filters.to}
                onChange={(event) => onFilters({ to: event.target.value })}
              />
            </label>
          </div>
        </details>
        <label>
          Search
          <input
            type="search"
            value={filters.q}
            placeholder="summary, target or rule"
            onChange={(event) => onFilters({ q: event.target.value })}
          />
        </label>
        <label className="inline">
          <input
            type="checkbox"
            checked={filters.attention}
            onChange={(event) => onFilters({ attention: event.target.checked })}
          />
          Only what needs attention
        </label>
        <label className="inline">
          <input
            type="checkbox"
            checked={filters.group}
            onChange={(event) => onFilters({ group: event.target.checked })}
          />
          Group by attempt
        </label>
        <label className="inline">
          <input
            type="checkbox"
            checked={filters.follow}
            onChange={(event) => onFilters({ follow: event.target.checked })}
          />
          Follow live
        </label>
      </form>

      <p className={`connection ${status.tone}`} role="status">
        {status.text}
      </p>

      {stream.loading && flat.length === 0 ? (
        <p className="hint">Loading the trace…</p>
      ) : flat.length === 0 ? (
        <p className="empty">
          {filters.attention ||
          filters.q ||
          filters.category ||
          filters.status ||
          filters.attempt ||
          filters.stage ||
          filters.agent
            ? 'No events match these filters.'
            : 'No trace events were captured for this run. Events appear here as the run proceeds; manual sessions and runs started before tracing existed have none.'}
        </p>
      ) : (
        <div ref={list} role="listbox" aria-label="Trace events" onKeyDown={onKeyDown} className="trace-list">
          {groups.map((group) => (
            <div key={group.key} className="trace-group">
              <h4>
                {group.label}
                {group.subtitle && <span className="meta"> · {group.subtitle}</span>}
                <span className="meta"> · {group.events.length} event(s)</span>
              </h4>
              <ul>
                {group.events.map((event) => (
                  <Row
                    key={event.eventId}
                    event={event}
                    selected={event.eventId === firstFocusable}
                    incompleteCall={event.callId !== null && incomplete.has(event.callId)}
                    indent={event.parentSessionId !== null}
                    onSelect={onSelect}
                    registerRef={registerRef}
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {stream.hasMore && (
        <button type="button" onClick={stream.loadMore}>
          Load more events
        </button>
      )}
    </section>
  )
}
