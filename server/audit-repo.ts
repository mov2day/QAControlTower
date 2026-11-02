import type { DatabaseSync } from 'node:sqlite'
import type {
  AuditCheckpoint,
  AuditEvent,
  AuditFilter,
  AuditPage,
  AuditRecord,
  AuditVerificationReport,
} from '../src/types.js'
import { auditDigest } from './audit.js'

const MAX_PAGE = 500

const toRecord = (row: Record<string, unknown>): AuditRecord => ({
  ...(JSON.parse(String(row.json)) as AuditEvent),
  seq: Number(row.seq),
})

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`)

/** Read side of the durable, append-only audit log. Writes happen through the state store's transaction. */
export class AuditRepository {
  constructor(private readonly db: DatabaseSync) {}

  count(filter: AuditFilter = {}): number {
    const { where, params } = this.where(filter)
    return Number(this.db.prepare(`SELECT COUNT(*) AS n FROM audit ${where}`).get(...params)?.n ?? 0)
  }

  /** Newest first. `cursor` is the `seq` of the last row already seen. */
  query(filter: AuditFilter = {}, cursor: number | null = null, limit = 100, offset = 0): AuditPage {
    const size = Math.max(1, Math.min(limit, MAX_PAGE))
    const { where, params } = this.where(filter, cursor)
    const rows = this.db
      .prepare(`SELECT seq, json FROM audit ${where} ORDER BY seq DESC LIMIT ? OFFSET ?`)
      .all(...params, size + 1, offset)
    const events = rows.slice(0, size).map(toRecord)
    return {
      events,
      nextCursor: rows.length > size ? events[events.length - 1].seq : null,
      total: this.count(filter),
    }
  }

  byId(id: string): AuditRecord | null {
    const row = this.db.prepare('SELECT seq, json FROM audit WHERE id = ?').get(id)
    return row ? toRecord(row) : null
  }

  head(): AuditCheckpoint | null {
    const row = this.db.prepare('SELECT seq, json FROM audit ORDER BY seq DESC LIMIT 1').get()
    if (!row) return null
    const event = toRecord(row)
    return { seq: event.seq, id: event.id, hash: event.hash ?? '', at: event.at }
  }

  /**
   * Checks the chain over [fromSeq, toSeq] (default: everything), anchored on the event just before
   * the range so a slice can be verified without reading the whole log.
   */
  verify(range: { fromSeq?: number; toSeq?: number } = {}): AuditVerificationReport {
    const total = this.count()
    const head = this.head()
    const first = Number(this.db.prepare('SELECT MIN(seq) AS s FROM audit').get()?.s ?? 0)
    const fromSeq = Math.max(range.fromSeq ?? first, first)
    const toSeq = range.toSeq ?? head?.seq ?? 0
    const report: AuditVerificationReport = {
      ok: true,
      checked: 0,
      unchained: 0,
      problems: [],
      range: total === 0 ? null : { fromSeq, toSeq },
      missingRanges: [],
      retentionBoundary: false,
      head,
      total,
    }
    if (total === 0) return report

    let previous: AuditRecord | null = null
    const anchor = this.db
      .prepare('SELECT seq, json FROM audit WHERE seq < ? ORDER BY seq DESC LIMIT 1')
      .get(fromSeq)
    if (anchor) previous = toRecord(anchor)

    let lastSeq = previous?.seq ?? fromSeq - 1
    const rows = this.db
      .prepare('SELECT seq, json FROM audit WHERE seq >= ? AND seq <= ? ORDER BY seq ASC')
      .iterate(fromSeq, toSeq)
    for (const row of rows) {
      const event = toRecord(row)
      if (previous && event.seq > lastSeq + 1) {
        report.missingRanges.push({ fromSeq: lastSeq + 1, toSeq: event.seq - 1 })
        report.problems.push(`seq ${lastSeq + 1}-${event.seq - 1}: rows are missing from storage`)
      }
      lastSeq = event.seq
      if (!event.hash) {
        if (previous?.hash) report.problems.push(`${event.id}: unchained event after the chain began`)
        else report.unchained++
        previous = event
        continue
      }
      report.checked++
      if (auditDigest(event.prevHash ?? '', event) !== event.hash)
        report.problems.push(`${event.id}: content does not match its hash`)
      if (previous) {
        if (event.prevHash !== (previous.hash ?? ''))
          report.problems.push(`${event.id}: chain broken (an event was removed or inserted)`)
      } else if (event.prevHash) {
        // First stored event points at a predecessor that is no longer here: older trimming, not tampering.
        report.retentionBoundary = true
      }
      previous = event
    }
    report.ok = report.problems.length === 0
    return report
  }

  private where(filter: AuditFilter, cursor: number | null = null) {
    const clauses: string[] = []
    const params: (string | number)[] = []
    const eq = (column: string, value: string | undefined) => {
      if (value === undefined || value === '') return
      clauses.push(`${column} = ?`)
      params.push(value)
    }
    eq('actor', filter.actor)
    eq('binding_id', filter.bindingId)
    eq('run_id', filter.runId)
    eq('kind', filter.kind)
    eq('rule_id', filter.ruleId)
    eq('stage', filter.stage)
    if (filter.runtime) {
      clauses.push(
        "COALESCE((SELECT json_extract(r.json, '$.launch.runtime') FROM runs r WHERE r.id = audit.run_id), 'unknown') = ?",
      )
      params.push(filter.runtime)
    }
    if (filter.launchPath) {
      clauses.push(
        "COALESCE((SELECT json_extract(r.json, '$.launch.launchPath') FROM runs r WHERE r.id = audit.run_id), 'unknown') = ?",
      )
      params.push(filter.launchPath)
    }
    if (filter.from) {
      clauses.push('at >= ?')
      params.push(filter.from)
    }
    if (filter.to) {
      clauses.push('at <= ?')
      params.push(filter.to)
    }
    if (filter.text) {
      clauses.push(
        "(json_extract(json, '$.title') LIKE ? ESCAPE '\\' OR json_extract(json, '$.detail') LIKE ? ESCAPE '\\')",
      )
      const like = `%${escapeLike(filter.text)}%`
      params.push(like, like)
    }
    if (cursor !== null) {
      clauses.push('seq < ?')
      params.push(cursor)
    }
    return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params }
  }
}
