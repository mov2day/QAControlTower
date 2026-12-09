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

MIGRATIONS.push({
  version: 5,
  name: 'test-evidence',
  up(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      binding_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      attempt_id TEXT,
      execution_id TEXT,
      test_result_id TEXT,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      original_sha256 TEXT,
      storage_key TEXT NOT NULL,
      origin TEXT NOT NULL,
      redaction TEXT NOT NULL,
      availability TEXT NOT NULL DEFAULT 'available',
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      retain_until TEXT,
      expired_at TEXT
    )`)
    db.exec('CREATE INDEX IF NOT EXISTS artifacts_run ON artifacts(run_id, created_at)')
    db.exec('CREATE INDEX IF NOT EXISTS artifacts_sha ON artifacts(sha256)')
    db.exec('CREATE INDEX IF NOT EXISTS artifacts_execution ON artifacts(execution_id)')
    db.exec(`CREATE TABLE IF NOT EXISTS test_executions (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      attempt_id TEXT,
      framework TEXT NOT NULL,
      format TEXT NOT NULL,
      format_version TEXT NOT NULL,
      parser_version TEXT NOT NULL,
      source TEXT NOT NULL,
      imported_by TEXT NOT NULL,
      imported_at TEXT NOT NULL,
      receipt_id TEXT NOT NULL,
      counts TEXT NOT NULL
    )`)
    db.exec('CREATE INDEX IF NOT EXISTS executions_run ON test_executions(run_id, imported_at)')
    db.exec(`CREATE TABLE IF NOT EXISTS test_results (
      id TEXT PRIMARY KEY,
      execution_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      attempt_id TEXT,
      suite TEXT NOT NULL,
      name TEXT NOT NULL,
      file TEXT,
      project TEXT,
      browser TEXT,
      parameters TEXT,
      identity TEXT NOT NULL,
      retry INTEGER NOT NULL,
      status TEXT NOT NULL,
      duration_ms INTEGER,
      error_message TEXT,
      error_stack TEXT,
      error_kind TEXT NOT NULL,
      stdout TEXT,
      attachments TEXT NOT NULL,
      ordinal INTEGER NOT NULL
    )`)
    db.exec('CREATE INDEX IF NOT EXISTS results_run ON test_results(run_id, attempt_id, ordinal)')
    db.exec('CREATE INDEX IF NOT EXISTS results_identity ON test_results(identity)')
    db.exec('CREATE INDEX IF NOT EXISTS results_execution ON test_results(execution_id, ordinal)')
    db.exec(`CREATE TABLE IF NOT EXISTS failure_records (
      id TEXT PRIMARY KEY,
      binding_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      attempt_id TEXT,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      fingerprint_version INTEGER NOT NULL,
      title TEXT NOT NULL,
      observation TEXT NOT NULL,
      inference TEXT,
      source TEXT NOT NULL,
      execution_id TEXT,
      result_id TEXT,
      event_id TEXT,
      at TEXT NOT NULL
    )`)
    db.exec('CREATE INDEX IF NOT EXISTS failures_run ON failure_records(run_id)')
    db.exec('CREATE INDEX IF NOT EXISTS failures_fingerprint ON failure_records(binding_id, fingerprint)')
    db.exec(`CREATE TABLE IF NOT EXISTS ingestion_receipts (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      attempt_id TEXT,
      format TEXT NOT NULL,
      producer TEXT NOT NULL,
      idempotency_key TEXT,
      payload_hash TEXT NOT NULL,
      parser_version TEXT NOT NULL,
      outcome TEXT NOT NULL,
      reason TEXT,
      accepted INTEGER NOT NULL,
      rejected INTEGER NOT NULL,
      execution_id TEXT,
      received_at TEXT NOT NULL,
      context TEXT NOT NULL,
      warnings TEXT NOT NULL,
      UNIQUE (run_id, idempotency_key)
    )`)
    db.exec(`CREATE TABLE IF NOT EXISTS ingestion_credentials (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      binding_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      attempt_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT
    )`)
  },
})

MIGRATIONS.push({
  version: 6,
  name: 'trace-retention-boundaries',
  up(db) {
    // Where trace history was removed under a retention policy, so coverage never reads the gap as "nothing happened".
    db.exec(`CREATE TABLE IF NOT EXISTS trace_retention (
      run_id TEXT PRIMARY KEY,
      deleted INTEGER NOT NULL,
      before TEXT NOT NULL,
      at TEXT NOT NULL
    )`)
    db.exec('CREATE INDEX IF NOT EXISTS trace_received ON trace_events(received_at)')
  },
})

MIGRATIONS.push({
  version: 7,
  name: 'repo-memory',
  up(db) {
    // Owner-approved, per-binding hints. Own table so it outlives the windowed state; only `approved` rows reach a prompt.
    db.exec(`CREATE TABLE IF NOT EXISTS repo_memory (
      id TEXT PRIMARY KEY,
      binding_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      content_key TEXT NOT NULL,
      source_run_id TEXT,
      evidence_ref TEXT,
      status TEXT NOT NULL,
      decided_by TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT,
      UNIQUE (binding_id, content_key)
    )`)
    db.exec('CREATE INDEX IF NOT EXISTS memory_binding ON repo_memory(binding_id, status)')
  },
})
