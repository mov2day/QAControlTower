import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { AuditEvent, TowerState } from '../src/types.js'
import type { StateStore } from './store.js'

type Collection = 'bindings' | 'runs' | 'audit'
const COLLECTIONS: Collection[] = ['bindings', 'runs', 'audit']

/**
 * SQLite-backed Tower state.
 *
 * The orchestrator still mutates one in-memory `TowerState`; each save writes only the rows
 * that changed (bindings, runs and audit events are one row each, keyed by id) in a single
 * transaction. Collections are newest-first arrays, so insertion order (`seq`) is the order.
 * Uses Node's built-in `node:sqlite`, so there is nothing native to compile.
 */
export class SqliteTowerStore implements StateStore<TowerState> {
  private readonly db: DatabaseSync
  private state: TowerState
  private readonly written: Record<Collection, Map<string, string>> = {
    bindings: new Map(),
    runs: new Map(),
    audit: new Map(),
  }
  private writtenSettings = ''
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    file: string,
    private readonly seed: () => TowerState,
    /** A previous JSON-file state, imported once when the database is new. */
    private readonly importFrom?: string,
  ) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
    for (const table of COLLECTIONS) {
      this.db.exec(
        `CREATE TABLE IF NOT EXISTS ${table} (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, json TEXT NOT NULL)`,
      )
    }
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    this.db.exec('CREATE INDEX IF NOT EXISTS audit_seq ON audit(seq)')
    this.state = seed()
  }

  async load(): Promise<TowerState> {
    const initialised = this.db.prepare("SELECT value FROM meta WHERE key = 'settings'").get()
    if (initialised) {
      this.state = { ...this.seed(), settings: JSON.parse(String(initialised.value)) }
      for (const table of COLLECTIONS) {
        const rows = this.db.prepare(`SELECT id, json FROM ${table} ORDER BY seq DESC`).all()
        ;(this.state[table] as unknown[]) = rows.map((row) => JSON.parse(String(row.json)))
        for (const row of rows) this.written[table].set(String(row.id), String(row.json))
      }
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

  get(): TowerState {
    return structuredClone(this.state)
  }

  /** Newest-first page of the audit log, straight from the database. */
  auditPage(limit: number, offset = 0): AuditEvent[] {
    return this.db
      .prepare('SELECT json FROM audit ORDER BY seq DESC LIMIT ? OFFSET ?')
      .all(limit, offset)
      .map((row) => JSON.parse(String(row.json)) as AuditEvent)
  }

  update<R>(mutator: (state: TowerState) => R): Promise<R> {
    const next = this.queue.then(() => {
      const result = mutator(this.state)
      try {
        this.persist()
      } catch (error) {
        // In-memory state stays the source of truth for live runs; a failed write must not stop the governor.
        console.error('[store] could not persist state:', error)
      }
      return result
    })
    this.queue = next.catch(() => undefined)
    return next
  }

  close() {
    this.db.close()
  }

  private persist() {
    this.db.exec('BEGIN')
    try {
      for (const table of COLLECTIONS) this.syncCollection(table)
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
    } catch (error) {
      this.db.exec('ROLLBACK')
      // Rows are re-diffed against what the database really holds on the next save.
      this.resetWritten()
      throw error
    }
  }

  private syncCollection(table: Collection) {
    const written = this.written[table]
    const items = this.state[table] as { id: string }[]
    const upsert = this.db.prepare(
      `INSERT INTO ${table} (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json`,
    )
    const seen = new Set<string>()
    // Oldest first so new rows get ascending seq and the newest-first order survives a reload.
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
    for (const table of COLLECTIONS) {
      this.written[table].clear()
      for (const row of this.db.prepare(`SELECT id, json FROM ${table}`).all()) {
        this.written[table].set(String(row.id), String(row.json))
      }
    }
    const settings = this.db.prepare("SELECT value FROM meta WHERE key = 'settings'").get()
    this.writtenSettings = settings ? String(settings.value) : ''
  }
}
