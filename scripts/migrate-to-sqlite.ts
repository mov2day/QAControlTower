import { join } from 'node:path'
import { migrateJsonToSqlite } from '../server/json-migration.js'

const json = process.argv[2] ?? join(process.cwd(), 'data', 'control-tower.json')
const db = process.argv[3] ?? json.replace(/\.json$/, '.db')

try {
  const result = await migrateJsonToSqlite(json, db)
  console.log(`Backed up ${json} to ${result.backup}`)
  console.log(
    `Created ${result.database}: ${result.bindings} binding(s), ${result.runs} run(s), ${result.auditEvents} audit event(s).`,
  )
  console.log(
    result.auditChainOk
      ? 'Audit chain verified.'
      : 'WARNING: the audit chain did not verify; keep the backup.',
  )
  console.log('Start the Tower with CT_DATA_FILE pointing at the new .db file.')
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
