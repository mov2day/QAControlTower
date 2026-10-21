import type { DatabaseSync } from 'node:sqlite'
import type { Migration } from './db.js'

const COLLECTIONS = ['bindings', 'runs', 'audit']

/** Append new migrations; never edit one that has shipped. */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'baseline',
    up(db) {
      for (const table of COLLECTIONS) {
        db.exec(
          `CREATE TABLE IF NOT EXISTS ${table} (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, json TEXT NOT NULL)`,
        )
      }
      db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
      db.exec('CREATE INDEX IF NOT EXISTS audit_seq ON audit(seq)')
    },
  },
  {
    version: 2,
    name: 'audit-append-only-queryable',
    up(db) {
      for (const column of ['at', 'kind', 'actor', 'binding_id', 'run_id', 'rule_id', 'stage']) {
        const has = db.prepare('PRAGMA table_info(audit)').all().some((row) => row.name === column)
        if (!has) db.exec(`ALTER TABLE audit ADD COLUMN ${column} TEXT`)
      }
      backfillAuditColumns(db)
      db.exec('CREATE INDEX IF NOT EXISTS audit_run ON audit(run_id, seq)')
      db.exec('CREATE INDEX IF NOT EXISTS audit_binding ON audit(binding_id, seq)')
      db.exec('CREATE INDEX IF NOT EXISTS audit_actor ON audit(actor, seq)')
      db.exec('CREATE INDEX IF NOT EXISTS audit_at ON audit(at)')
      // Application-level append-only: casual UPDATE/DELETE statements are refused.
      db.exec(
        `CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END`,
      )
      db.exec(
        `CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END`,
      )
    },
  },
  {
    version: 3,
    name: 'session-links',
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS session_links (
        session_id TEXT PRIMARY KEY,
        binding_id TEXT NOT NULL,
        run_id TEXT,
        attempt_id TEXT,
        stage TEXT,
        agent_id TEXT,
        parent_session_id TEXT,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`)
      db.exec('CREATE INDEX IF NOT EXISTS session_links_run ON session_links(run_id)')
    },
  },
]

function backfillAuditColumns(db: DatabaseSync) {
  const update = db.prepare(
    'UPDATE audit SET at = ?, kind = ?, actor = ?, binding_id = ?, run_id = ?, rule_id = ?, stage = ? WHERE seq = ?',
  )
  for (const row of db.prepare('SELECT seq, json FROM audit').all()) {
    const event = JSON.parse(String(row.json)) as Record<string, string | null | undefined>
    update.run(
      event.at ?? null,
      event.kind ?? null,
      event.actor ?? null,
      event.bindingId ?? null,
      event.runId ?? null,
      event.ruleId ?? null,
      event.stage ?? null,
      Number(row.seq),
    )
  }
}
