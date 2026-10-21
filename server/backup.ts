import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AuditRepository } from './audit-repo.js'

export interface BackupReport {
  destination: string
  integrityCheck: string
  schemaVersion: number
  counts: { bindings: number; runs: number; auditEvents: number; traceEvents: number; artifacts: number }
  auditChainOk: boolean
  auditChainProblems: string[]
}

const count = (db: DatabaseSync, table: string) => {
  try {
    return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? 0)
  } catch {
    return 0
  }
}

/** Opens a database read-only and reports whether it is whole: SQLite’s own check, row counts and the audit chain. */
export function inspectDatabase(file: string): BackupReport {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const integrity = String(db.prepare('PRAGMA integrity_check').get()?.integrity_check ?? 'unknown')
    const version = Number(db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()?.v ?? 0)
    const audit = new AuditRepository(db).verify()
    return {
      destination: file,
      integrityCheck: integrity,
      schemaVersion: version,
      counts: {
        bindings: count(db, 'bindings'),
        runs: count(db, 'runs'),
        auditEvents: count(db, 'audit'),
        traceEvents: count(db, 'trace_events'),
        artifacts: count(db, 'artifacts'),
      },
      auditChainOk: audit.ok,
      auditChainProblems: audit.problems.slice(0, 5),
    }
  } finally {
    db.close()
  }
}

/**
 * A consistent copy of a live database (`VACUUM INTO` is safe while the Tower runs), checked
 * straight away: a backup that cannot be opened and verified is reported as failed, not trusted.
 * Artifact bytes are plain files under the artifacts folder and are copied with ordinary tools.
 */
export async function backupDatabase(source: string, destination: string): Promise<BackupReport> {
  if (!existsSync(source)) throw new Error(`No database at ${source}.`)
  if (existsSync(destination))
    throw new Error(`${destination} already exists; refusing to overwrite a backup.`)
  await mkdir(dirname(destination), { recursive: true })
  const db = new DatabaseSync(source, { readOnly: true })
  try {
    db.exec(`VACUUM INTO '${destination.replace(/'/g, "''")}'`)
  } finally {
    db.close()
  }
  const report = inspectDatabase(destination)
  if (report.integrityCheck !== 'ok')
    throw new Error(`The backup failed SQLite’s integrity check: ${report.integrityCheck}`)
  return report
}
