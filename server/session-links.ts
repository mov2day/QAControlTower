import type { DatabaseSync } from 'node:sqlite'
import type { Stage } from '../src/types.js'

export interface SessionLink {
  sessionId: string
  bindingId: string
  runId: string | null
  attemptId: string | null
  stage: Stage | null
  agentId: string | null
  parentSessionId: string | null
  /** `tower` for sessions the orchestrator created; `plugin` for ones first seen by the plugin. */
  source: 'tower' | 'plugin'
  createdAt: string
}

const fromRow = (row: Record<string, unknown>): SessionLink => ({
  sessionId: String(row.session_id),
  bindingId: String(row.binding_id),
  runId: (row.run_id as string | null) ?? null,
  attemptId: (row.attempt_id as string | null) ?? null,
  stage: (row.stage as Stage | null) ?? null,
  agentId: (row.agent_id as string | null) ?? null,
  parentSessionId: (row.parent_session_id as string | null) ?? null,
  source: row.source as SessionLink['source'],
  createdAt: String(row.created_at),
})

/** Persisted session-to-run/attempt mapping, so correlation survives a Tower restart. */
export class SessionLinks {
  constructor(private readonly db: DatabaseSync) {}

  /** First write wins for ownership: a session already linked to a binding cannot be re-pointed at another. */
  link(link: Omit<SessionLink, 'createdAt'> & { createdAt?: string }): SessionLink {
    const existing = this.get(link.sessionId)
    if (existing) {
      if (existing.bindingId !== link.bindingId) {
        throw new Error(`Session ${link.sessionId} belongs to another binding.`)
      }
      // Same binding: allow filling in run/attempt that were unknown when first seen.
      this.db
        .prepare(
          'UPDATE session_links SET run_id = COALESCE(run_id, ?), attempt_id = COALESCE(attempt_id, ?), stage = COALESCE(stage, ?), agent_id = COALESCE(agent_id, ?), parent_session_id = COALESCE(parent_session_id, ?) WHERE session_id = ?',
        )
        .run(link.runId, link.attemptId, link.stage, link.agentId, link.parentSessionId, link.sessionId)
      return this.get(link.sessionId)!
    }
    const createdAt = link.createdAt ?? new Date().toISOString()
    this.db
      .prepare(
        'INSERT INTO session_links (session_id, binding_id, run_id, attempt_id, stage, agent_id, parent_session_id, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        link.sessionId,
        link.bindingId,
        link.runId,
        link.attemptId,
        link.stage,
        link.agentId,
        link.parentSessionId,
        link.source,
        createdAt,
      )
    return { ...link, createdAt }
  }

  get(sessionId: string): SessionLink | null {
    const row = this.db.prepare('SELECT * FROM session_links WHERE session_id = ?').get(sessionId)
    return row ? fromRow(row) : null
  }

  forRun(runId: string): SessionLink[] {
    return this.db
      .prepare('SELECT * FROM session_links WHERE run_id = ? ORDER BY created_at')
      .all(runId)
      .map(fromRow)
  }
}
