import type { DatabaseSync } from 'node:sqlite'
import type { RetentionPolicy, TowerState } from '../src/types.js'
import { appendAudit } from './audit.js'
import type { ArtifactStore } from './artifact-store.js'
import type { EvidenceRepository } from './evidence-repo.js'
import { RepoMemory } from './repo-memory.js'
import type { StateStore } from './store.js'

export const DAY_MS = 24 * 60 * 60_000

export const retainUntilFor = (
  policy: RetentionPolicy | null | undefined,
  createdAt: string,
): string | null =>
  policy?.artifactDays ? new Date(Date.parse(createdAt) + policy.artifactDays * DAY_MS).toISOString() : null

export interface SweepResult {
  expiredArtifacts: string[]
  filesRemoved: number
  traceEventsRemoved: number
  runsAffected: string[]
  orphanFilesRemoved: number
  memoryRemoved: number
}

interface SweepDeps {
  db: DatabaseSync
  evidence: EvidenceRepository
  artifacts: ArtifactStore
  store: StateStore<TowerState>
}

/** Re-dates every artifact still held, after an administrator changes the policy. */
export function applyArtifactPolicy(db: DatabaseSync, policy: RetentionPolicy | null | undefined) {
  const days = policy?.artifactDays ?? null
  if (days === null) {
    db.prepare("UPDATE artifacts SET retain_until = NULL WHERE availability = 'available'").run()
    return
  }
  db.prepare(
    "UPDATE artifacts SET retain_until = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, ?) WHERE availability = 'available'",
  ).run(`+${days} days`)
}

/**
 * Applies the retention policy. Artifact bytes expire but their metadata stays as a tombstone; a
 * run’s trace is thinned only once the run has finished, and the boundary is recorded so coverage
 * says so. Audit events are not touched: nothing here can delete them.
 */
export async function sweepRetention(deps: SweepDeps, now = new Date()): Promise<SweepResult> {
  const { db, evidence, artifacts, store } = deps
  const policy = store.get().settings.retention ?? null
  const result: SweepResult = {
    expiredArtifacts: [],
    filesRemoved: 0,
    traceEventsRemoved: 0,
    runsAffected: [],
    orphanFilesRemoved: 0,
    memoryRemoved: 0,
  }
  const stamp = now.toISOString()

  if (policy) {
    const due = db
      .prepare(
        "SELECT id, run_id, storage_key FROM artifacts WHERE availability = 'available' AND retain_until IS NOT NULL AND retain_until <= ?",
      )
      .all(stamp)
    for (const row of due) {
      evidence.setAvailability(String(row.id), 'expired', stamp)
      result.expiredArtifacts.push(String(row.id))
      if (!result.runsAffected.includes(String(row.run_id))) result.runsAffected.push(String(row.run_id))
    }
    // Bytes go only when no other available artifact still shares them.
    for (const key of new Set(due.map((row) => String(row.storage_key)))) {
      if (evidence.storageReferences(key) === 0 && (await artifacts.exists(key))) {
        await artifacts.remove(key)
        result.filesRemoved += 1
      }
    }
  }

  if (policy?.traceDays) {
    const cutoff = new Date(now.getTime() - policy.traceDays * DAY_MS).toISOString()
    const finished = store.get().runs.filter((run) => run.endedAt !== null && run.endedAt < cutoff)
    for (const run of finished) {
      const removed = Number(
        db.prepare('DELETE FROM trace_events WHERE run_id = ? AND received_at < ?').run(run.id, cutoff)
          .changes,
      )
      if (removed === 0) continue
      result.traceEventsRemoved += removed
      db.prepare(
        `INSERT INTO trace_retention (run_id, deleted, before, at) VALUES (?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET deleted = deleted + excluded.deleted, before = excluded.before, at = excluded.at`,
      ).run(run.id, removed, cutoff, stamp)
      if (!result.runsAffected.includes(run.id)) result.runsAffected.push(run.id)
    }
  }

  // Repo memory carries its own expiry; it is hints, not evidence, so it is simply removed when due.
  result.memoryRemoved = new RepoMemory(db).purgeExpired(now)

  result.orphanFilesRemoved = await artifacts.sweepOrphans(
    (key) => evidence.storageReferences(key) > 0 || evidence.anyReference(key),
    now,
  )

  if (result.expiredArtifacts.length > 0 || result.traceEventsRemoved > 0) {
    await store.update((state) => {
      appendAudit(state, {
        actor: 'system',
        kind: 'system',
        title: 'Retention policy applied',
        detail: `${result.expiredArtifacts.length} artifact(s) expired (metadata kept), ${result.traceEventsRemoved} trace event(s) removed from ${result.runsAffected.length} run(s). Audit history is never removed automatically.`,
        bindingId: null,
        runId: null,
        stage: null,
        policyVersion: null,
        ruleId: 'RETENTION-APPLIED',
        refs: result.expiredArtifacts.slice(0, 50),
      })
    })
  }
  return result
}
