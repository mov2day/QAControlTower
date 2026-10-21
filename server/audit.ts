import { createHash, randomUUID } from 'node:crypto'
import type { AuditEvent, AuditKind, TowerState } from '../src/types.js'

export const AUDIT_CAP = 1000

export type AuditInput = Omit<AuditEvent, 'id' | 'at' | 'hash' | 'prevHash' | 'v'> & { kind: AuditKind }

/**
 * Canonical serialisation. Events without `v` keep the original field list so previously
 * recorded chains still verify; version 2 also covers identity, reason and correlation.
 */
const canonical = (event: AuditEvent): unknown[] => {
  const legacy = [
    event.id,
    event.at,
    event.kind,
    event.title,
    event.detail,
    event.bindingId,
    event.runId,
    event.stage,
    event.policyVersion,
    event.ruleId,
    event.actor ?? null,
  ]
  if (event.v !== 2) return legacy
  return [
    ...legacy,
    event.v,
    event.actorId ?? null,
    event.actorRole ?? null,
    event.reason ?? null,
    event.correlationId ?? null,
    event.attemptId ?? null,
    event.refs ?? null,
  ]
}

export const auditDigest = (previous: string, event: AuditEvent) =>
  createHash('sha256')
    .update(`${previous}\n${JSON.stringify(canonical(event))}`)
    .digest('hex')

const digest = auditDigest

/**
 * Appends to the newest-first audit log, chaining each event to the one before it so that
 * editing, removing or inserting a stored event is detectable by `verifyAuditChain`.
 */
export function appendAudit(state: TowerState, input: AuditInput): AuditEvent {
  const prevHash = state.audit[0]?.hash ?? ''
  const event: AuditEvent = {
    ...input,
    v: 2,
    id: `evt_${randomUUID().slice(0, 12)}`,
    at: new Date().toISOString(),
  }
  event.prevHash = prevHash
  event.hash = digest(prevHash, event)
  state.audit.unshift(event)
  return event
}

/**
 * Drops events beyond the recent window from memory. Stores call this only after a write, so a
 * large batch inside one mutation is persisted whole before anything leaves the window.
 */
export function trimAuditWindow(state: TowerState): void {
  if (state.audit.length > AUDIT_CAP) state.audit.length = AUDIT_CAP
}

export interface AuditVerification {
  ok: boolean
  /** Hash-chained events examined. */
  checked: number
  /** Events recorded before chaining existed, or trimmed from the chain's start. */
  unchained: number
  problems: string[]
}

export function verifyAuditChain(audit: AuditEvent[]): AuditVerification {
  const problems: string[] = []
  let checked = 0
  let unchained = 0
  let previous: AuditEvent | null = null

  // Oldest first: the chain can only start, never resume, after unchained events.
  for (let index = audit.length - 1; index >= 0; index--) {
    const event = audit[index]
    if (!event.hash) {
      if (previous) problems.push(`${event.id}: unchained event after the chain began`)
      else unchained++
      continue
    }
    checked++
    if (digest(event.prevHash ?? '', event) !== event.hash)
      problems.push(`${event.id}: content does not match its hash`)
    if (previous && event.prevHash !== previous.hash)
      problems.push(`${event.id}: chain broken (an event was removed or inserted)`)
    previous = event
  }
  return { ok: problems.length === 0, checked, unchained, problems }
}
