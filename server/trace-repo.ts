import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type {
  ProducerHealth,
  TraceCategory,
  TraceCoverage,
  TraceEvent,
  TraceFilter,
  TracePage,
  TraceSource,
  TraceStatus,
} from '../src/types.js'

export type { ProducerHealth, TraceCoverage, TraceFilter, TracePage }
import { REDACTION_POLICY_VERSION, redactPayload, redactString } from './redact.js'
import type { SessionLinks } from './session-links.js'
import { MAX_PAYLOAD_BYTES, traceContentHash, type TraceBatch, type TraceEventInput } from './trace-events.js'

export type ReceiptStatus = 'accepted' | 'duplicate' | 'conflict' | 'rejected'

export interface EventReceipt {
  eventId: string
  status: ReceiptStatus
  seq?: number
  reason?: string
}

export interface IngestResult {
  receipts: EventReceipt[]
  /** Events refused because their session belongs to another binding. */
  crossBinding: number
}

const ATTENTION =
  "(status IN ('failed','denied','interrupted') OR (exit_code IS NOT NULL AND exit_code != 0) OR category = 'capture')"
const MAX_PAGE = 200

const fromRow = (row: Record<string, unknown>): TraceEvent => ({
  schema: 1,
  eventId: String(row.event_id),
  seq: Number(row.seq),
  source: row.source as TraceSource,
  producerId: String(row.producer_id),
  producerSeq: row.producer_seq === null ? null : Number(row.producer_seq),
  sourceTime: String(row.source_time),
  receivedAt: String(row.received_at),
  bindingId: (row.binding_id as string | null) ?? null,
  runId: (row.run_id as string | null) ?? null,
  attemptId: (row.attempt_id as string | null) ?? null,
  sessionId: (row.session_id as string | null) ?? null,
  parentSessionId: (row.parent_session_id as string | null) ?? null,
  callId: (row.call_id as string | null) ?? null,
  parentEventId: (row.parent_event_id as string | null) ?? null,
  category: row.category as TraceCategory,
  status: row.status as TraceStatus,
  tool: (row.tool as string | null) ?? null,
  target: (row.target as string | null) ?? null,
  agentId: (row.agent_id as string | null) ?? null,
  ruleId: (row.rule_id as string | null) ?? null,
  policyHash: (row.policy_hash as string | null) ?? null,
  exitCode: row.exit_code === null ? null : Number(row.exit_code),
  summary: String(row.summary),
  payload: row.payload ? (JSON.parse(String(row.payload)) as Record<string, unknown>) : null,
  redaction: JSON.parse(String(row.redaction)),
  artifactIds: JSON.parse(String(row.artifact_ids ?? '[]')),
  unresolved: Number(row.unresolved) === 1,
})

/** What the Tower itself records about a run's lifecycle. */
export interface TowerTraceInput {
  category: TraceCategory
  status: TraceStatus
  summary: string
  bindingId: string | null
  runId: string | null
  attemptId?: string | null
  sessionId?: string | null
  parentSessionId?: string | null
  callId?: string | null
  agentId?: string | null
  tool?: string | null
  target?: string | null
  ruleId?: string | null
  /** A command's exit code; null when it is not known. */
  exitCode?: number | null
  parentEventId?: string | null
  source?: TraceSource
  payload?: Record<string, unknown>
}

const INSERT = `INSERT INTO trace_events (event_id, producer_id, content_hash, source, producer_seq, source_time, received_at,
  binding_id, run_id, attempt_id, session_id, parent_session_id, call_id, parent_event_id, category, status,
  tool, target, agent_id, rule_id, policy_hash, exit_code, summary, payload, redaction, unresolved)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`

export class TraceRepository {
  private towerSeq: number | null = null

  constructor(
    private readonly db: DatabaseSync,
    private readonly links: SessionLinks,
  ) {}

  /**
   * Stores a producer's batch in one transaction and returns a receipt per event. The caller
   * acknowledges the producer only after this returns, i.e. after the commit.
   */
  ingest(bindingId: string, batch: TraceBatch, now = new Date()): IngestResult {
    const receipts: EventReceipt[] = []
    let crossBinding = 0
    this.db.exec('BEGIN')
    try {
      for (const range of batch.lostRanges ?? []) {
        this.db
          .prepare(
            'INSERT OR IGNORE INTO capture_gaps (producer_id, binding_id, from_seq, to_seq, reason, declared_at) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .run(
            batch.producerId,
            bindingId,
            range.from,
            range.to,
            redactString(range.reason).value,
            now.toISOString(),
          )
      }
      for (const input of batch.events) {
        const receipt = this.ingestOne(bindingId, batch.producerId, input, now)
        if (receipt.reason === 'cross-binding') crossBinding++
        receipts.push(receipt)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return { receipts, crossBinding }
  }

  private ingestOne(bindingId: string, producerId: string, input: TraceEventInput, now: Date): EventReceipt {
    const hash = traceContentHash(input)
    const existing = this.db
      .prepare(
        'SELECT seq, content_hash, binding_id FROM trace_events WHERE producer_id = ? AND event_id = ?',
      )
      .get(producerId, input.eventId)
    if (existing) {
      if (existing.binding_id !== bindingId) {
        return { eventId: input.eventId, status: 'rejected', reason: 'cross-binding' }
      }
      return String(existing.content_hash) === hash
        ? { eventId: input.eventId, status: 'duplicate', seq: Number(existing.seq) }
        : {
            eventId: input.eventId,
            status: 'conflict',
            reason: 'An event with this id was already recorded with different content.',
          }
    }

    // Ownership comes from the authenticated binding and persisted links, never from the payload.
    let runId: string | null = null
    let attemptId: string | null = null
    let unresolved = false
    let parentSessionId = input.parentSessionId ?? null
    if (input.sessionId) {
      const link = this.links.get(input.sessionId)
      if (link && link.bindingId !== bindingId) {
        return { eventId: input.eventId, status: 'rejected', reason: 'cross-binding' }
      }
      const parentLink = input.parentSessionId ? this.links.get(input.parentSessionId) : null
      if (parentLink && parentLink.bindingId !== bindingId) {
        return { eventId: input.eventId, status: 'rejected', reason: 'cross-binding' }
      }
      const owner = link?.runId ? link : parentLink?.runId ? parentLink : null
      if (owner) {
        runId = owner.runId
        attemptId = owner.attemptId
      } else {
        unresolved = true
      }
      if (!link) {
        this.links.link({
          sessionId: input.sessionId,
          bindingId,
          runId,
          attemptId,
          stage: owner?.stage ?? null,
          agentId: input.agentId ?? null,
          parentSessionId,
          source: 'plugin',
        })
      } else if (!parentSessionId) {
        parentSessionId = link.parentSessionId
      }
    }

    const summary = redactString(input.summary)
    const target = input.target === undefined ? null : redactString(input.target)
    let payload = input.payload === undefined ? null : redactPayload(input.payload)
    const markers = summary.markers + (target?.markers ?? 0) + (payload?.markers ?? 0)
    let payloadJson = payload ? JSON.stringify(payload.value) : null
    if (payloadJson && Buffer.byteLength(payloadJson) > MAX_PAYLOAD_BYTES) {
      payloadJson = JSON.stringify({ truncated: true, bytes: Buffer.byteLength(payloadJson) })
      payload = null
    }

    const result = this.db
      .prepare(INSERT)
      .run(
        input.eventId,
        producerId,
        hash,
        'plugin',
        input.producerSeq ?? null,
        input.sourceTime,
        now.toISOString(),
        bindingId,
        runId,
        attemptId,
        input.sessionId ?? null,
        parentSessionId,
        input.callId ?? null,
        input.parentEventId ?? null,
        input.category,
        input.status,
        input.tool ?? null,
        target?.value ?? null,
        input.agentId ?? null,
        input.ruleId ?? null,
        input.policyHash ?? null,
        input.exitCode ?? null,
        summary.value,
        payloadJson,
        JSON.stringify({ applied: markers > 0, markers, policy: REDACTION_POLICY_VERSION }),
        unresolved ? 1 : 0,
      )
    return { eventId: input.eventId, status: 'accepted', seq: Number(result.lastInsertRowid) }
  }

  /** A lifecycle event recorded by the Tower itself. Returns its sequence number. */
  recordTower(input: TowerTraceInput, now = new Date()): number {
    if (this.towerSeq === null) {
      const row = this.db
        .prepare("SELECT MAX(producer_seq) AS n FROM trace_events WHERE producer_id = 'tower'")
        .get()
      this.towerSeq = row?.n === null || row?.n === undefined ? 0 : Number(row.n) + 1
    }
    const seq = this.towerSeq++
    const summary = redactString(input.summary)
    const payload = input.payload ? redactPayload(input.payload) : null
    const markers = summary.markers + (payload?.markers ?? 0)
    const eventId = `tower-${randomUUID().slice(0, 12)}`
    const result = this.db
      .prepare(INSERT)
      .run(
        eventId,
        'tower',
        eventId,
        input.source ?? 'tower',
        seq,
        now.toISOString(),
        now.toISOString(),
        input.bindingId,
        input.runId,
        input.attemptId ?? null,
        input.sessionId ?? null,
        input.parentSessionId ?? null,
        input.callId ?? null,
        input.parentEventId ?? null,
        input.category,
        input.status,
        input.tool ?? null,
        input.target === undefined || input.target === null ? null : redactString(input.target).value,
        input.agentId ?? null,
        input.ruleId ?? null,
        null,
        input.exitCode ?? null,
        summary.value,
        payload ? JSON.stringify(payload.value) : null,
        JSON.stringify({ applied: markers > 0, markers, policy: REDACTION_POLICY_VERSION }),
        0,
      )
    return Number(result.lastInsertRowid)
  }

  /**
   * Attributes earlier events to a run once a link to it is known (a manual session that the
   * Tower later adopts). Only the same binding's events are touched.
   */
  adopt(sessionId: string, bindingId: string, runId: string, attemptId: string | null): number {
    const result = this.db
      .prepare(
        'UPDATE trace_events SET run_id = ?, attempt_id = ?, unresolved = 0 WHERE session_id = ? AND binding_id = ? AND unresolved = 1',
      )
      .run(runId, attemptId, sessionId, bindingId)
    return Number(result.changes)
  }

  get(eventId: string, runId?: string): TraceEvent | null {
    const row = this.db
      .prepare(`SELECT * FROM trace_events WHERE event_id = ? ${runId ? 'AND run_id = ?' : ''} LIMIT 1`)
      .get(...(runId ? [eventId, runId] : [eventId]))
    return row ? fromRow(row) : null
  }

  /** Events of one run in arrival order, `after` being the last `seq` already seen. */
  forRun(runId: string, filter: TraceFilter = {}, after = 0, limit = 100): TracePage {
    const size = Math.max(1, Math.min(limit, MAX_PAGE))
    const clauses = ['run_id = ?', 'seq > ?']
    const params: (string | number)[] = [runId, after]
    const eq = (column: string, value: string | undefined) => {
      if (!value) return
      clauses.push(`${column} = ?`)
      params.push(value)
    }
    if (filter.attemptId) {
      const ids = filter.attemptId.split(',').filter(Boolean).slice(0, 50)
      clauses.push(`attempt_id IN (${ids.map(() => '?').join(',')})`)
      params.push(...ids)
    }
    eq('category', filter.category)
    eq('status', filter.status)
    eq('agent_id', filter.agentId)
    eq('tool', filter.tool)
    eq('session_id', filter.sessionId)
    if (filter.from) {
      clauses.push('source_time >= ?')
      params.push(filter.from)
    }
    if (filter.to) {
      clauses.push('source_time <= ?')
      params.push(filter.to)
    }
    if (filter.text) {
      clauses.push("(summary LIKE ? ESCAPE '\\' OR target LIKE ? ESCAPE '\\' OR rule_id LIKE ? ESCAPE '\\')")
      const like = `%${filter.text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
      params.push(like, like, like)
    }
    if (filter.attention) clauses.push(ATTENTION)
    const rows = this.db
      .prepare(`SELECT * FROM trace_events WHERE ${clauses.join(' AND ')} ORDER BY seq ASC LIMIT ?`)
      .all(...params, size + 1)
    const events = rows.slice(0, size).map(fromRow)
    return {
      events,
      nextAfter: events.length ? events[events.length - 1].seq : null,
      hasMore: rows.length > size,
    }
  }

  /**
   * Usage events not currently linked to a Tower run. These may come from manual sessions or from
   * events whose session has not yet been linked; attribution can change when a session is adopted.
   */
  manualUsageSince(sinceIso: string): { sessions: number; messages: number; tokens: number; cost: number } {
    const row = this.db
      .prepare(
        `SELECT COUNT(DISTINCT session_id) AS sessions, COUNT(*) AS messages,
                COALESCE(SUM(COALESCE(json_extract(payload, '$.input'), 0) + COALESCE(json_extract(payload, '$.output'), 0)
                  + COALESCE(json_extract(payload, '$.reasoning'), 0)), 0) AS tokens,
                COALESCE(SUM(COALESCE(json_extract(payload, '$.cost'), 0)), 0) AS cost
           FROM trace_events
          WHERE category = 'usage' AND source = 'plugin' AND run_id IS NULL AND received_at >= ?`,
      )
      .get(sinceIso)
    return {
      sessions: Number(row?.sessions ?? 0),
      messages: Number(row?.messages ?? 0),
      tokens: Number(row?.tokens ?? 0),
      cost: Math.round(Number(row?.cost ?? 0) * 10_000) / 10_000,
    }
  }

  /** Group unattributed usage by the binding's configured runtime, not by a guessed launch path. */
  unattributedUsageByRuntime(sinceIso: string): {
    runtime: 'opencode' | 'claude-code' | 'codex' | 'unknown'
    sessions: number
    messages: number
    tokens: number
    cost: number
  }[] {
    const rows = this.db
      .prepare(
        `
      SELECT CASE WHEN b.id IS NULL THEN 'unknown'
             WHEN COALESCE(json_extract(b.json, '$.runtime'), 'opencode') IN ('opencode', 'claude-code', 'codex')
             THEN COALESCE(json_extract(b.json, '$.runtime'), 'opencode') ELSE 'unknown' END AS runtime,
             COUNT(DISTINCT CASE WHEN t.session_id IS NOT NULL THEN json_array(t.binding_id, t.session_id) END) AS sessions,
             COUNT(*) AS messages,
             COALESCE(SUM(COALESCE(json_extract(t.payload, '$.input'), 0) + COALESCE(json_extract(t.payload, '$.output'), 0)
               + COALESCE(json_extract(t.payload, '$.reasoning'), 0)), 0) AS tokens,
             COALESCE(SUM(COALESCE(json_extract(t.payload, '$.cost'), 0)), 0) AS cost
        FROM trace_events t LEFT JOIN bindings b ON b.id = t.binding_id
       WHERE t.category = 'usage' AND t.source = 'plugin' AND t.run_id IS NULL AND t.received_at >= ?
       GROUP BY runtime ORDER BY runtime
    `,
      )
      .all(sinceIso)
    return rows.map((row) => ({
      runtime: String(row.runtime) as 'opencode' | 'claude-code' | 'codex' | 'unknown',
      sessions: Number(row.sessions),
      messages: Number(row.messages),
      tokens: Number(row.tokens),
      cost: Math.round(Number(row.cost) * 10_000) / 10_000,
    }))
  }

  countForRun(runId: string): number {
    return Number(
      this.db.prepare('SELECT COUNT(*) AS n FROM trace_events WHERE run_id = ?').get(runId)?.n ?? 0,
    )
  }

  /** Events of sessions the Tower could not attribute to any run, for one binding. */
  unresolvedFor(bindingId: string, limit = 100): TraceEvent[] {
    return this.db
      .prepare('SELECT * FROM trace_events WHERE binding_id = ? AND unresolved = 1 ORDER BY seq DESC LIMIT ?')
      .all(bindingId, Math.min(limit, MAX_PAGE))
      .map(fromRow)
  }

  /** Per-producer capture health for a binding: how much arrived, when, and what is known to be missing. */
  producerHealth(bindingId: string): ProducerHealth[] {
    const rows = this.db
      .prepare(
        `SELECT producer_id, COUNT(*) AS received, MAX(received_at) AS last_received, MAX(producer_seq) AS last_seq
           FROM trace_events WHERE binding_id = ? AND source = 'plugin' GROUP BY producer_id ORDER BY last_received DESC LIMIT 50`,
      )
      .all(bindingId)
    return rows.map((row) => {
      const producerId = String(row.producer_id)
      const seqs = this.db
        .prepare(
          'SELECT producer_seq FROM trace_events WHERE producer_id = ? AND producer_seq IS NOT NULL ORDER BY producer_seq',
        )
        .all(producerId)
        .map((entry) => Number(entry.producer_seq))
      const declared = this.db
        .prepare('SELECT from_seq, to_seq FROM capture_gaps WHERE producer_id = ?')
        .all(producerId)
        .map((entry) => ({ from: Number(entry.from_seq), to: Number(entry.to_seq) }))
      let unexplainedGaps = 0
      for (let i = 1; i < seqs.length; i++) {
        if (seqs[i] <= seqs[i - 1] + 1) continue
        const gap = { from: seqs[i - 1] + 1, to: seqs[i] - 1 }
        if (!declared.some((lost) => lost.from <= gap.from && lost.to >= gap.to)) unexplainedGaps++
      }
      return {
        producerId,
        received: Number(row.received),
        lastReceivedAt: String(row.last_received),
        lastProducerSeq: row.last_seq === null ? null : Number(row.last_seq),
        declaredLostRanges: declared.length,
        unexplainedGaps,
      }
    })
  }

  coverage(runId: string): TraceCoverage {
    const totals = this.db
      .prepare('SELECT COUNT(*) AS n, MIN(seq) AS first, MAX(seq) AS last FROM trace_events WHERE run_id = ?')
      .get(runId)
    const byCategory: Record<string, number> = {}
    for (const row of this.db
      .prepare('SELECT category, COUNT(*) AS n FROM trace_events WHERE run_id = ? GROUP BY category')
      .all(runId)) {
      byCategory[String(row.category)] = Number(row.n)
    }

    const calls = this.db
      .prepare(
        `SELECT call_id, MAX(tool) AS tool, MAX(target) AS target, MAX(session_id) AS session_id,
                MAX(CASE WHEN status IN ('completed','failed','denied','interrupted') THEN 1 ELSE 0 END) AS finished
           FROM trace_events WHERE run_id = ? AND call_id IS NOT NULL AND category IN ('tool','command','policy','delegation')
          GROUP BY call_id`,
      )
      .all(runId)
    const incompleteCalls = calls
      .filter((row) => Number(row.finished) === 0)
      .map((row) => ({
        callId: String(row.call_id),
        tool: (row.tool as string | null) ?? null,
        target: (row.target as string | null) ?? null,
        sessionId: (row.session_id as string | null) ?? null,
      }))

    const unresolved = Number(
      this.db.prepare('SELECT COUNT(*) AS n FROM trace_events WHERE run_id = ? AND unresolved = 1').get(runId)
        ?.n ?? 0,
    )

    const producers: TraceCoverage['producers'] = []
    for (const row of this.db
      .prepare("SELECT DISTINCT producer_id FROM trace_events WHERE run_id = ? AND source = 'plugin'")
      .all(runId)) {
      const producerId = String(row.producer_id)
      const seqs = this.db
        .prepare(
          'SELECT producer_seq FROM trace_events WHERE producer_id = ? AND producer_seq IS NOT NULL ORDER BY producer_seq',
        )
        .all(producerId)
        .map((entry) => Number(entry.producer_seq))
      const gaps: { from: number; to: number }[] = []
      for (let i = 1; i < seqs.length; i++) {
        if (seqs[i] > seqs[i - 1] + 1) gaps.push({ from: seqs[i - 1] + 1, to: seqs[i] - 1 })
      }
      const declaredLost = this.db
        .prepare('SELECT from_seq, to_seq, reason FROM capture_gaps WHERE producer_id = ? ORDER BY from_seq')
        .all(producerId)
        .map((entry) => ({
          from: Number(entry.from_seq),
          to: Number(entry.to_seq),
          reason: String(entry.reason),
        }))
      // A producer's events span many runs, so a gap may belong to another run's calls; report all
      // gaps in the producer's stream that it did not declare lost.
      const unexplained = gaps.filter(
        (gap) => !declaredLost.some((lost) => lost.from <= gap.from && lost.to >= gap.to),
      )
      producers.push({ producerId, received: seqs.length, gaps: unexplained, declaredLost })
    }

    const boundary = this.db
      .prepare('SELECT deleted, before, at FROM trace_retention WHERE run_id = ?')
      .get(runId)
    return {
      retention: boundary
        ? { deleted: Number(boundary.deleted), before: String(boundary.before), at: String(boundary.at) }
        : null,
      total: Number(totals?.n ?? 0),
      firstSeq: totals?.first === null || totals?.first === undefined ? null : Number(totals.first),
      lastSeq: totals?.last === null || totals?.last === undefined ? null : Number(totals.last),
      byCategory,
      incompleteCalls,
      unresolved,
      producers,
      caveats: [
        'Sequence gaps show loss between received events; they cannot show that events were captured before collection began or after the last acknowledged event.',
        'A permitted call without a completion event is incomplete, not successful.',
        'Exit codes are shown only where the runtime reported one; otherwise they are unknown.',
      ],
    }
  }
}
