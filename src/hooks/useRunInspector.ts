import { useCallback, useEffect, useRef, useState } from 'react'
import { api, AuthError } from '../api'
import type { RunDetail, TraceEvent, TraceFilter } from '../types'

const POLL_MS = 2000
/** A poll that has not succeeded for this long is shown as stale. */
export const STALE_AFTER_MS = 6000

export interface Connection {
  /** Last time the Tower answered; null before the first answer. */
  lastOkAt: number | null
  failures: number
  error: string | null
}

const describe = (caught: unknown) =>
  caught instanceof Error ? caught.message : 'Cannot reach the Control Tower API.'

/** One run's summary, control state and coverage, refreshed while it can still change. */
export function useRunDetail(runId: string, onSignOut?: (reason?: string) => void) {
  const [detail, setDetail] = useState<RunDetail | null>(null)
  const [connection, setConnection] = useState<Connection>({ lastOkAt: null, failures: 0, error: null })
  const [missing, setMissing] = useState(false)
  const active = useRef(true)
  const ticks = useRef(0)

  const refresh = useCallback(async () => {
    try {
      const next = await api.run(runId)
      setDetail(next)
      setMissing(false)
      setConnection({ lastOkAt: Date.now(), failures: 0, error: null })
      active.current = ['running', 'awaiting_review', 'pending'].includes(next.run.status)
    } catch (caught) {
      if (caught instanceof AuthError) return onSignOut?.('Your token is no longer valid. Sign in again.')
      if (caught instanceof Error && caught.message === 'Run not found.') {
        setMissing(true)
        return
      }
      setConnection((current) => ({ ...current, failures: current.failures + 1, error: describe(caught) }))
    }
  }, [runId, onSignOut])

  useEffect(() => {
    setDetail(null)
    setMissing(false)
    void refresh()
    const timer = setInterval(() => {
      // A finished run changes only through operator action, so it is polled less often.
      ticks.current += 1
      if (active.current || ticks.current % 5 === 0) void refresh()
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [refresh])

  return { detail, connection, missing, refresh }
}

export interface EventStream {
  events: TraceEvent[]
  loading: boolean
  hasMore: boolean
  connection: Connection
  loadMore: () => void
}

const PAGE = 100

/**
 * The run's trace under a filter. New events are appended after the highest sequence already held,
 * so what is on screen never reorders; a failed poll keeps what was loaded and retries.
 */
export function useRunEvents(runId: string, filter: TraceFilter, live: boolean): EventStream {
  const [events, setEvents] = useState<TraceEvent[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [connection, setConnection] = useState<Connection>({ lastOkAt: null, failures: 0, error: null })
  const lastSeq = useRef(0)
  const generation = useRef(0)
  const busy = useRef(false)
  const key = JSON.stringify(filter)

  const fetchMore = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    const mine = generation.current
    try {
      const page = await api.runEvents(runId, JSON.parse(key), lastSeq.current, PAGE)
      if (mine !== generation.current) return
      if (page.events.length > 0) {
        lastSeq.current = page.events[page.events.length - 1].seq
        setEvents((current) => [...current, ...page.events])
      }
      setHasMore(page.hasMore)
      setConnection({ lastOkAt: Date.now(), failures: 0, error: null })
    } catch (caught) {
      if (mine !== generation.current) return
      setConnection((current) => ({ ...current, failures: current.failures + 1, error: describe(caught) }))
    } finally {
      if (mine === generation.current) setLoading(false)
      busy.current = false
    }
  }, [runId, key])

  useEffect(() => {
    generation.current += 1
    lastSeq.current = 0
    busy.current = false
    setEvents([])
    setHasMore(false)
    setLoading(true)
    void fetchMore()
  }, [fetchMore])

  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => void fetchMore(), POLL_MS)
    return () => clearInterval(timer)
  }, [live, fetchMore])

  return { events, loading, hasMore, connection, loadMore: () => void fetchMore() }
}
