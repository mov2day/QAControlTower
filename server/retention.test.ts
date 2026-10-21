// @vitest-environment node
import { existsSync } from 'node:fs'
import { mkdtemp, utimes, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ArtifactRecord, RetentionPolicy, Run, TowerState } from '../src/types.js'
import { ArtifactRejected, ArtifactStore } from './artifact-store.js'
import { AuditRepository } from './audit-repo.js'
import { EvidenceRepository } from './evidence-repo.js'
import { createInspector, type Inspector } from './inspector.js'
import { DAY_MS, applyArtifactPolicy, retainUntilFor, sweepRetention } from './retention.js'
import { SqliteTowerStore } from './sqlite-store.js'
import { FakeProducer } from './testing/fake-producer.js'

const seed = (): TowerState => ({ bindings: [], runs: [], audit: [], settings: { repositoryRoots: [] } })
const policy = (over: Partial<RetentionPolicy> = {}): RetentionPolicy => ({
  artifactDays: null,
  traceDays: null,
  updatedAt: 'x',
  updatedBy: 'admin',
  reason: 'test policy',
  ...over,
})
const PNG = (n: number) =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, n)])

let store: SqliteTowerStore
let inspector: Inspector
let evidence: EvidenceRepository
let artifacts: ArtifactStore
let dir: string
const now = new Date('2026-06-01T00:00:00Z')
const daysAgo = (n: number) => new Date(now.getTime() - n * DAY_MS).toISOString()

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ct-retention-'))
  store = new SqliteTowerStore(':memory:', seed)
  await store.load()
  inspector = createInspector(store.database)
  evidence = new EvidenceRepository(store.database)
  artifacts = new ArtifactStore(join(dir, 'artifacts'))
})

const put = async (
  id: string,
  bytes: Buffer,
  createdAt: string,
  runId = 'run_1',
  retainUntil: string | null = null,
) => {
  const stored = await artifacts.commit(await artifacts.stageBuffer(bytes, 1_000_000), { mime: 'image/png' })
  const record: ArtifactRecord & { storageKey: string } = {
    id,
    bindingId: 'bnd_1',
    runId,
    attemptId: null,
    executionId: null,
    testResultId: null,
    name: `${id}.png`,
    mime: 'image/png',
    size: stored.size,
    sha256: stored.sha256,
    originalSha256: stored.originalSha256,
    origin: 'upload',
    redaction: stored.redaction,
    availability: 'available',
    createdAt,
    createdBy: 'dana',
    retainUntil,
    expiredAt: null,
    storageKey: stored.storageKey,
  }
  evidence.insertArtifact(record)
  return record
}
const sweep = (at = now) => sweepRetention({ db: store.database, evidence, artifacts, store }, at)
const setPolicy = async (value: RetentionPolicy | null) => {
  await store.update((state) => void (state.settings.retention = value))
  applyArtifactPolicy(store.database, value)
}

describe('artifact retention', () => {
  it('keeps everything while no policy is set', async () => {
    const old = await put('art_old', PNG(1), daysAgo(900))
    expect((await sweep()).expiredArtifacts).toEqual([])
    expect(evidence.artifact(old.id)!.availability).toBe('available')
    expect(await artifacts.exists(old.storageKey)).toBe(true)
  })

  it('expires artifacts past their date, removes the bytes, and keeps a tombstone', async () => {
    await setPolicy(policy({ artifactDays: 30 }))
    const old = await put(
      'art_old',
      PNG(1),
      daysAgo(40),
      'run_1',
      retainUntilFor(policy({ artifactDays: 30 }), daysAgo(40)),
    )
    const fresh = await put(
      'art_new',
      PNG(2),
      daysAgo(2),
      'run_1',
      retainUntilFor(policy({ artifactDays: 30 }), daysAgo(2)),
    )
    const result = await sweep()
    expect(result).toMatchObject({ expiredArtifacts: ['art_old'], filesRemoved: 1 })
    expect(evidence.artifact('art_old')).toMatchObject({
      availability: 'expired',
      name: 'art_old.png',
      sha256: old.sha256,
      expiredAt: now.toISOString(),
    })
    expect(await artifacts.exists(old.storageKey)).toBe(false)
    expect(evidence.artifact('art_new')!.availability).toBe('available')
    expect(await artifacts.exists(fresh.storageKey)).toBe(true)
    expect(evidence.artifactsForRun('run_1')).toHaveLength(2)
  })

  it('keeps shared bytes while another artifact still needs them', async () => {
    await setPolicy(policy({ artifactDays: 30 }))
    const a = await put('art_a', PNG(5), daysAgo(40), 'run_1', daysAgo(10))
    await put('art_b', PNG(5), daysAgo(1), 'run_2', new Date(now.getTime() + 20 * DAY_MS).toISOString())
    await sweep()
    expect(evidence.artifact('art_a')!.availability).toBe('expired')
    expect(await artifacts.exists(a.storageKey)).toBe(true)
  })

  it('re-dates what is already stored when the policy changes, and clears it when removed', async () => {
    await put('art_old', PNG(1), daysAgo(40))
    await setPolicy(policy({ artifactDays: 30 }))
    expect(evidence.artifact('art_old')!.retainUntil).toBe(
      new Date(Date.parse(daysAgo(40)) + 30 * DAY_MS).toISOString().replace(/\.\d+Z$/, '.000Z'),
    )
    await setPolicy(null)
    expect(evidence.artifact('art_old')!.retainUntil).toBeNull()
    expect((await sweep()).expiredArtifacts).toEqual([])
  })

  it('records one audit event per sweep and never touches the audit history', async () => {
    await setPolicy(policy({ artifactDays: 1 }))
    await put('art_old', PNG(1), daysAgo(5), 'run_1', daysAgo(1))
    const audit = new AuditRepository(store.database)
    const before = audit.count()
    await sweep()
    expect(audit.count()).toBe(before + 1)
    expect(audit.query({ ruleId: 'RETENTION-APPLIED' }).events[0]).toMatchObject({
      detail: expect.stringContaining('1 artifact(s) expired'),
    })
    expect(audit.verify().ok).toBe(true)
    await sweep()
    expect(audit.count()).toBe(before + 1)
  })

  it('refuses to serve an expired artifact’s content but still lists it', async () => {
    await setPolicy(policy({ artifactDays: 1 }))
    await put('art_old', PNG(1), daysAgo(5), 'run_1', daysAgo(1))
    await sweep()
    const listed = evidence.artifactsForRun('run_1')[0]
    expect(listed.availability).toBe('expired')
    expect(evidence.runBytes('run_1')).toBe(0)
  })
})

describe('trace retention', () => {
  const finished = (id: string, endedAt: string | null) =>
    ({
      id,
      bindingId: 'bnd_1',
      status: endedAt ? 'passed' : 'running',
      endedAt,
      stages: [],
    }) as unknown as Run
  const ingestAt = (runId: string, sessionId: string, at: Date) => {
    inspector.links.link({
      sessionId,
      bindingId: 'bnd_1',
      runId,
      attemptId: null,
      stage: null,
      agentId: null,
      parentSessionId: null,
      source: 'tower',
    })
    const producer = new FakeProducer({ sessionId, producerId: `p-${runId}` })
    inspector.trace.ingest('bnd_1', producer.batch(producer.scenario()), at)
  }

  it('thins only finished runs, leaves a boundary, and keeps newer events and live runs', async () => {
    await store.update(
      (state) => void state.runs.push(finished('run_old', daysAgo(60)), finished('run_live', null)),
    )
    await setPolicy(policy({ traceDays: 30 }))
    ingestAt('run_old', 'ses_old', new Date(daysAgo(50)))
    ingestAt('run_live', 'ses_live', new Date(daysAgo(50)))
    const before = inspector.trace.countForRun('run_old')
    const result = await sweep()
    expect(result.traceEventsRemoved).toBe(before)
    expect(inspector.trace.countForRun('run_old')).toBe(0)
    expect(inspector.trace.countForRun('run_live')).toBe(before)
    const coverage = inspector.trace.coverage('run_old')
    expect(coverage.retention).toMatchObject({ deleted: before })
    expect(coverage.retention!.before).toBe(daysAgo(30))
    expect(inspector.trace.coverage('run_live').retention).toBeNull()
  })

  it('does nothing without a trace policy', async () => {
    await store.update((state) => void state.runs.push(finished('run_old', daysAgo(600))))
    await setPolicy(policy({ artifactDays: 10 }))
    ingestAt('run_old', 'ses_old', new Date(daysAgo(500)))
    expect((await sweep()).traceEventsRemoved).toBe(0)
  })
})

describe('orphans and storage pressure', () => {
  it('removes abandoned uploads and unreferenced files after the grace period, never referenced ones', async () => {
    const kept = await put('art_keep', PNG(1), daysAgo(1))
    const orphan = await artifacts.commit(await artifacts.stageBuffer(PNG(9), 1_000_000), {
      mime: 'image/png',
    })
    await mkdir(join(dir, 'artifacts', '_quarantine'), { recursive: true })
    const leftover = join(dir, 'artifacts', '_quarantine', 'abandoned')
    await writeFile(leftover, 'half an upload')
    const long = new Date(now.getTime() - 5 * 60 * 60_000)
    await utimes(leftover, long, long)
    await utimes(artifacts.pathFor(orphan.storageKey), long, long)

    const removed = await artifacts.sweepOrphans((key) => evidence.anyReference(key), now)
    expect(removed).toBe(2)
    expect(existsSync(leftover)).toBe(false)
    expect(await artifacts.exists(orphan.storageKey)).toBe(false)
    expect(await artifacts.exists(kept.storageKey)).toBe(true)
  })

  it('leaves a very recent unreferenced file alone, since its import may still be committing', async () => {
    const fresh = await artifacts.commit(await artifacts.stageBuffer(PNG(8), 1_000_000), {
      mime: 'image/png',
    })
    expect(await artifacts.sweepOrphans(() => false, new Date())).toBe(0)
    expect(await artifacts.exists(fresh.storageKey)).toBe(true)
  })

  it('refuses new evidence when it would eat into the free-space reserve, and says so plainly', async () => {
    const tight = new ArtifactStore(join(dir, 'tight'), async () => 300 * 1024 * 1024, 256 * 1024 * 1024)
    await tight.ensureSpace(10 * 1024 * 1024)
    await expect(tight.ensureSpace(100 * 1024 * 1024)).rejects.toMatchObject({ status: 507 })
    await expect(tight.ensureSpace(100 * 1024 * 1024)).rejects.toThrow(/nearly full.*in reserve/)
    expect(new ArtifactRejected('x', 507).status).toBe(507)
  })
})
