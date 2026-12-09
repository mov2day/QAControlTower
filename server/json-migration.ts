import { copyFileSync, existsSync } from 'node:fs'
import type { TowerState } from '../src/types.js'
import { AuditRepository } from './audit-repo.js'
import { SqliteTowerStore } from './sqlite-store.js'

export interface JsonMigrationResult {
  backup: string
  database: string
  bindings: number
  runs: number
  auditEvents: number
  auditChainOk: boolean
}

const seed = (): TowerState => ({ bindings: [], runs: [], audit: [], settings: { repositoryRoots: [] } })

/**
 * Explicit, backed-up move from the JSON file store to SQLite, which the Run Inspector needs for
 * durable traces and audit history. The JSON file is left in place (and copied to a backup first);
 * the database is refused if it already exists so nothing is overwritten.
 */
export async function migrateJsonToSqlite(
  jsonFile: string,
  databaseFile: string,
): Promise<JsonMigrationResult> {
  if (!existsSync(jsonFile)) throw new Error(`No JSON state found at ${jsonFile}.`)
  if (existsSync(databaseFile)) throw new Error(`${databaseFile} already exists; refusing to overwrite it.`)
  const backup = `${jsonFile}.pre-sqlite.bak`
  if (!existsSync(backup)) copyFileSync(jsonFile, backup)

  const store = new SqliteTowerStore(databaseFile, seed, jsonFile)
  try {
    const state = await store.load()
    const verification = new AuditRepository(store.database).verify()
    return {
      backup,
      database: databaseFile,
      bindings: state.bindings.length,
      runs: state.runs.length,
      auditEvents: store.auditTotal(),
      auditChainOk: verification.ok,
    }
  } finally {
    store.close()
  }
}
