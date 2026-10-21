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
        const has = db
          .prepare('PRAGMA table_info(audit)')
          .all()
          .some((row) => row.name === column)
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

MIGRATIONS.push({
  version: 4,
  name: 'trace-events',
  up(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS trace_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL,
      producer_id TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      source TEXT NOT NULL,
      producer_seq INTEGER,
      source_time TEXT NOT NULL,
      received_at TEXT NOT NULL,
      binding_id TEXT,
      run_id TEXT,
      attempt_id TEXT,
      session_id TEXT,
      parent_session_id TEXT,
      call_id TEXT,
      parent_event_id TEXT,
      category TEXT NOT NULL,
      status TEXT NOT NULL,
      tool TEXT,
      target TEXT,
      agent_id TEXT,
      rule_id TEXT,
      policy_hash TEXT,
      exit_code INTEGER,
      summary TEXT NOT NULL,
      payload TEXT,
      redaction TEXT NOT NULL,
      artifact_ids TEXT NOT NULL DEFAULT '[]',
      unresolved INTEGER NOT NULL DEFAULT 0,
      UNIQUE (producer_id, event_id)
    )`)
    db.exec('CREATE INDEX IF NOT EXISTS trace_run ON trace_events(run_id, seq)')
    db.exec('CREATE INDEX IF NOT EXISTS trace_attempt ON trace_events(attempt_id, seq)')
    db.exec('CREATE INDEX IF NOT EXISTS trace_binding ON trace_events(binding_id, seq)')
    db.exec('CREATE INDEX IF NOT EXISTS trace_session ON trace_events(session_id, seq)')
    db.exec('CREATE INDEX IF NOT EXISTS trace_call ON trace_events(call_id)')
    db.exec('CREATE INDEX IF NOT EXISTS trace_producer ON trace_events(producer_id, producer_seq)')
    db.exec('CREATE INDEX IF NOT EXISTS trace_unresolved ON trace_events(unresolved, session_id)')
    db.exec(`CREATE TABLE IF NOT EXISTS capture_gaps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      producer_id TEXT NOT NULL,
      binding_id TEXT,
      from_seq INTEGER NOT NULL,
      to_seq INTEGER NOT NULL,
      reason TEXT NOT NULL,
      declared_at TEXT NOT NULL,
      UNIQUE (producer_id, from_seq, to_seq)
    )`)
  },
})
