import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export interface Migration {
  version: number
  name: string
  up(db: DatabaseSync): void
}

export interface MigrationResult {
  from: number
  to: number
  applied: string[]
  /** Copy of the database taken before any migration touched it, when one was needed. */
  backup: string | null
}

export function currentVersion(db: DatabaseSync): number {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)',
  )
  const row = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()
  return Number(row?.version ?? 0)
}

/**
 * Applies pending migrations in order, each in its own transaction. An existing database that
 * already holds data is copied aside first, so a bad migration can be undone by restoring the copy.
 */
export function migrate(db: DatabaseSync, file: string, migrations: Migration[]): MigrationResult {
  const from = currentVersion(db)
  const pending = migrations
    .filter((migration) => migration.version > from)
    .sort((a, b) => a.version - b.version)
  const result: MigrationResult = { from, to: from, applied: [], backup: null }
  if (pending.length === 0) return result

  const target = pending[pending.length - 1].version
  if (from > 0 && file !== ':memory:' && existsSync(file)) {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    result.backup = `${file}.pre-v${target}.bak`
    if (!existsSync(result.backup)) copyFileSync(file, result.backup)
  }

  for (const migration of pending) {
    db.exec('BEGIN')
    try {
      migration.up(db)
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        new Date().toISOString(),
      )
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw new Error(
        `Migration ${migration.version} (${migration.name}) failed: ${error instanceof Error ? error.message : error}`,
      )
    }
    result.applied.push(`${migration.version}:${migration.name}`)
    result.to = migration.version
  }
  return result
}

export function openDatabase(
  file: string,
  migrations: Migration[],
): { db: DatabaseSync; migration: MigrationResult } {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;')
  return { db, migration: migrate(db, file, migrations) }
}
