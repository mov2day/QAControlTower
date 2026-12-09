import type { DatabaseSync } from 'node:sqlite'
import { AuditRepository } from './audit-repo.js'
import { RepoMemory } from './repo-memory.js'
import { SessionLinks } from './session-links.js'
import { TraceRepository } from './trace-repo.js'

/** The durable, queryable side of the Run Inspector: everything that lives in SQLite tables beside the state. */
export interface Inspector {
  links: SessionLinks
  trace: TraceRepository
  audit: AuditRepository
  memory: RepoMemory
}

export function createInspector(db: DatabaseSync): Inspector {
  const links = new SessionLinks(db)
  return { links, trace: new TraceRepository(db, links), audit: new AuditRepository(db), memory: new RepoMemory(db) }
}
