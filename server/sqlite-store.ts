import { existsSync, readFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { AuditEvent, TowerState } from '../src/types.js'
import { AUDIT_CAP, trimAuditWindow } from './audit.js'
import { openDatabase, type MigrationResult } from './db.js'
import { MIGRATIONS } from './migrations.js'
import { StorageError, type StateStore, type StorageHealth } from './store.js'

type Collection = 'bindings' | 'runs' | 'audit'
const COLLECTIONS: Collection[] = ['bindings', 'runs', 'audit']

/**
 * SQLite-backed Tower state.
 *
 * The orchestrator still mutates one in-memory `TowerState`; each save writes only the rows
 * that changed (bindings and runs are one row each, keyed by id) in a single transaction.
 * Collections are newest-first arrays, so insertion order (`seq`) is the order.
 *
 * The audit log is different: rows are append-only and never deleted or rewritten, and
 * `state.audit` is only the most recent window. Older events stay queryable through
 * `AuditRepository`. Uses Node's built-in `node:sqlite`, so there is nothing native to compile.
 */
export class SqliteTowerStore implements StateStore<TowerState> {
  private readonly db: DatabaseSync
  readonly migration: MigrationResult
  private state: TowerState
  private readonly written: Record<Collection, Map<string, string>> = {
    bindings: new Map(),
    runs: new Map(),
    audit: new Map(),
  }
  private writtenSettings = ''
  private queue: Promise<unknown> = Promise.resolve()
  private lastError: { message: string; at: string } | null = null

  constructor(
    file: string,
    private readonly seed: () => TowerState,
    /** A previous JSON-file state, imported once when the database is new. */
    private readonly importFrom?: string,
  ) {
    const opened = openDatabase(file, MIGRATIONS)
    this.db = opened.db
    this.migration = opened.migration
    this.state = seed()
  }

  /** The shared connection, for repositories that keep high-volume records in their own tables. */
  get database(): DatabaseSync {
    return this.db
  }

  async load(): Promise<TowerState> {
    const initialised = this.db.prepare("SELECT value FROM meta WHERE key = 'settings'").get()
    if (initialised) {
      this.state = { ...this.seed(), settings: JSON.parse(String(initialised.value)) }
      this.loadWindow()
      this.writtenSettings = JSON.stringify(this.state.settings)
    } else {
      this.state =
        this.importFrom && existsSync(this.importFrom)
          ? { ...this.seed(), ...(JSON.parse(readFileSync(this.importFrom, 'utf8')) as TowerState) }
          : this.seed()
      this.persist()
    }
    return this.get()
  }

  private loadWindow() {
    for (const table of COLLECTIONS) {
      const limit = table === 'audit' ? AUDIT_CAP : -1
      const rows = this.db.prepare(`SELECT id, json FROM ${table} ORDER BY seq DESC LIMIT ?`).all(limit)
      ;(this.state[table] as unknown[]) = rows.map((row) => JSON.parse(String(row.json)))
      this.written[table].clear()
      for (const row of rows) this.written[table].set(String(row.id), String(row.json))
    }
  }

  get(): TowerState {
    return structuredClone(this.state)
  }

  read<R>(selector: (state: Readonly<TowerState>) => R): R {
    return selector(this.state)
  }

  /** Newest-first page of the audit log, straight from the database. */
  auditPage(limit: number, offset = 0): AuditEvent[] {
    return this.db
      .prepare('SELECT json FROM audit ORDER BY seq DESC LIMIT ? OFFSET ?')
      .all(limit, offset)
      .map((row) => JSON.parse(String(row.json)) as AuditEvent)
  }

  /** Every audit event ever recorded, not just the in-memory window. */
  auditTotal(): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM audit').get()?.n ?? 0)
  }

  update<R>(mutator: (state: TowerState) => R): Promise<R> {
    const next = this.queue.then(() => {
      const result = mutator(this.state)
      try {
        this.persist()
        this.lastError = null
      } catch (error) {
        // In-memory state stays the source of truth for live runs; a failed write must not stop the governor.
        this.noteFailure(error)
        console.error('[store] could not persist state:', error)
      }
      return result
    })
    this.queue = next.catch(() => undefined)
    return next
  }

  commit<R>(mutator: (state: TowerState) => R, alongside?: () => void): Promise<R> {
    const next = this.queue.then(() => {
      const before = structuredClone(this.state)
      let result: R
      try {
        result = mutator(this.state)
      } catch (error) {
        this.state = before
        throw error
      }
      try {
        this.persist(alongside)
      } catch (error) {
        this.state = before
        this.resetWritten()
        this.noteFailure(error)
        throw new StorageError(
          `State could not be saved: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      this.lastError = null
      return result
    })
    this.queue = next.catch(() => undefined)
    return next
  }

  health(): StorageHealth {
    return {
      durable: true,
      degraded: this.lastError !== null,
      lastError: this.lastError?.message ?? null,
      lastErrorAt: this.lastError?.at ?? null,
    }
  }

  private noteFailure(error: unknown) {
    this.lastError = {
      message: error instanceof Error ? error.message : String(error),
      at: new Date().toISOString(),
    }
  }

  close() {
    this.db.close()
  }

  private persist(alongside?: () => void) {
    this.db.exec('BEGIN')
    try {
      // Records in side tables share this transaction, so they and the state change stand or fall together.
      alongside?.()
      this.appendAuditRows()
      this.syncCollection('bindings')
      this.syncCollection('runs')
      const settings = JSON.stringify(this.state.settings)
      if (settings !== this.writtenSettings) {
        this.db
          .prepare(
            "INSERT INTO meta (key, value) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          )
          .run(settings)
        this.writtenSettings = settings
      }
      this.db.exec('COMMIT')
      trimAuditWindow(this.state)
    } catch (error) {
      this.db.exec('ROLLBACK')
      // Rows are re-diffed against what the database really holds on the next save.
      this.resetWritten()
      throw error
    }
  }

  /** Audit rows are only ever inserted: an edited or trimmed in-memory event never changes storage. */
  private appendAuditRows() {
    const written = this.written.audit
    const insert = this.db.prepare(
      'INSERT OR IGNORE INTO audit (id, json, at, kind, actor, binding_id, run_id, rule_id, stage) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    // Oldest first so new rows get ascending seq and the newest-first order survives a reload.
    for (let index = this.state.audit.length - 1; index >= 0; index--) {
      const event = this.state.audit[index]
      if (written.has(event.id)) continue
      insert.run(
        event.id,
        JSON.stringify(event),
        event.at,
        event.kind,
        event.actor ?? null,
        event.bindingId,
        event.runId,
        event.ruleId,
        event.stage,
      )
      written.set(event.id, event.id)
    }
  }

  private syncCollection(table: 'bindings' | 'runs') {
    const written = this.written[table]
    const items = this.state[table] as { id: string }[]
    const upsert = this.db.prepare(
      `INSERT INTO ${table} (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json`,
    )
    const seen = new Set<string>()
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index]
      seen.add(item.id)
      const json = JSON.stringify(item)
      if (written.get(item.id) === json) continue
      upsert.run(item.id, json)
      written.set(item.id, json)
    }
    const remove = this.db.prepare(`DELETE FROM ${table} WHERE id = ?`)
    for (const id of [...written.keys()]) {
      if (seen.has(id)) continue
      remove.run(id)
      written.delete(id)
    }
  }

  private resetWritten() {
    for (const table of ['bindings', 'runs'] as const) {
      this.written[table].clear()
      for (const row of this.db.prepare(`SELECT id, json FROM ${table}`).all()) {
        this.written[table].set(String(row.id), String(row.json))
      }
    }
    this.written.audit.clear()
    for (const event of this.state.audit) {
      const stored = this.db.prepare('SELECT 1 AS present FROM audit WHERE id = ?').get(event.id)
      if (stored) this.written.audit.set(event.id, event.id)
    }
    const settings = this.db.prepare("SELECT value FROM meta WHERE key = 'settings'").get()
    this.writtenSettings = settings ? String(settings.value) : ''
  }
}
