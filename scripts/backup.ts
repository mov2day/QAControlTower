import { join } from 'node:path'
import { backupDatabase, inspectDatabase } from '../server/backup.js'

const [command, a, b] = process.argv.slice(2)
const usage =
  'Usage: tsx scripts/backup.ts backup [source.db] [destination.db]\n       tsx scripts/backup.ts check <database.db>'

try {
  if (command === 'check' && a) {
    console.log(JSON.stringify(inspectDatabase(a), null, 2))
  } else if (command === 'backup') {
    const source = a ?? join(process.cwd(), 'data', 'control-tower.db')
    const destination = b ?? `${source}.${new Date().toISOString().replace(/[:.]/g, '-')}.bak`
    const report = await backupDatabase(source, destination)
    console.log(`Backed up ${source} to ${destination}`)
    console.log(JSON.stringify(report, null, 2))
    console.log(
      'Copy the artifacts folder beside the database with your usual tools; artifact files are named by their hash.',
    )
  } else {
    console.error(usage)
    process.exit(2)
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
