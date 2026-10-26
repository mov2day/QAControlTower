// @vitest-environment node
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Run, TowerState } from '../src/types.js'
import { ArtifactStore } from './artifact-store.js'
import { appendAudit } from './audit.js'
import { backupDatabase, inspectDatabase } from './backup.js'
import { EvidenceRepository } from './evidence-repo.js'
import { buildEvidenceV2, verifyBundleV2, type EvidenceBundleV2 } from './export-v2.js'
import { ingestReport } from './ingestion/pipeline.js'
import { createInspector, type Inspector } from './inspector.js'
import { SqliteTowerStore } from './sqlite-store.js'
import { FakeProducer } from './testing/fake-producer.js'

const seed = (): TowerState => ({ bindings: [], runs: [], audit: [], settings: { repositoryRoots: [] } })
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(40, 4),
])

let dir: string
let file: string
let store: SqliteTowerStore
let inspector: Inspector
let evidence: EvidenceRepository
let artifacts: ArtifactStore
let artifactSha: string

const stage = (attemptId: string) =>
  ({
    stage: 'execute',
    agentId: 'executer',
    status: 'passed',
    sessionId: 'ses_1',
    attemptId,
    startedAt: 'a',
    endedAt: 'b',
    output: 'done',
    diff: '',
    denials: [],
    commands: [{ command: 'npm test', exit: 1, output: '' }],
    flags: [],
    autoReviews: [],
    review: null,
    error: null,
  }) as Run['stages'][number]

const makeRun = (over: Partial<Run> = {}): Run =>
  ({
    id: 'run_1',
    bindingId: 'bnd_1',
    repositoryPath: '/r',
    repositoryName: 'shop',
    policyVersion: 2,
    task: 'fix',
    status: 'passed',
    stages: [stage('att_2')],
    attempts: [
      {
        id: 'att_1',
        stage: stage('att_1'),
        ordinal: 1,
        cause: 'initial',
        previousAttemptId: null,
        supersededBy: 'repair',
        archivedAt: 'x',
      },
    ],
    repairs: [],
    escalation: null,
    startedAt: '2026-01-01T00:00:00Z',
    endedAt: '2026-01-01T01:00:00Z',
    snapshot: {
      schema: 1,
      hash: 'a'.repeat(64),
      capturedAt: 'x',
      bindingId: 'bnd_1',
      policyVersion: 2,
      compilerVersion: 9,
      deployedAt: null,
      instructions: [],
      skills: [],
      verificationOk: true,
      orgPolicyHash: '',
      configHash: null,
      defaultModel: null,
      agents: [],
      pipeline: [],
      budgets: { maxRunMinutes: 5, maxRepairAttempts: 1 },
    },
    ...over,
  }) as unknown as Run

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ct-export-'))
  file = join(dir, 'tower.db')
  store = new SqliteTowerStore(file, seed)
  await store.load()
  inspector = createInspector(store.database)
  evidence = new EvidenceRepository(store.database)
  artifacts = new ArtifactStore(join(dir, 'artifacts'))
  await store.update((state) => {
    state.runs.push(makeRun(), makeRun({ id: 'run_legacy', snapshot: undefined }))
    for (let i = 0; i < 3; i++)
      appendAudit(state, {
        kind: 'system',
        title: `event ${i}`,
        detail: '',
        bindingId: 'bnd_1',
        runId: 'run_1',
        stage: null,
        policyVersion: 2,
        ruleId: null,
        actor: 'alice (owner)',
      })
    appendAudit(state, {
      kind: 'system',
      title: 'unrelated',
      detail: '',
      bindingId: 'bnd_2',
      runId: 'run_other',
      stage: null,
      policyVersion: 1,
      ruleId: null,
      actor: 'bob',
    })
  })
  inspector.links.link({
    sessionId: 'ses_1',
    bindingId: 'bnd_1',
    runId: 'run_1',
    attemptId: 'att_2',
    stage: 'execute',
    agentId: 'executer',
    parentSessionId: null,
    source: 'tower',
  })
  const producer = new FakeProducer({ sessionId: 'ses_1' })
  inspector.trace.ingest('bnd_1', producer.batch(producer.scenario()))
  const body = JSON.stringify({
    schema: 1,
    framework: 'r',
    tests: [
      {
        name: 'discount',
        suite: 'cart',
        status: 'failed',
        error: { message: 'expect(1).toBe(2)' },
        attachments: [
          { name: 'shot', path: 'out/shot.png' },
          { name: 'gone', path: 'out/gone.png' },
        ],
      },
    ],
  })
  const upload = await artifacts.commit(await artifacts.stageBuffer(PNG, 1_000_000), { mime: 'image/png' })
  artifactSha = upload.sha256
  evidence.insertArtifact({
    id: 'art_up',
    bindingId: 'bnd_1',
    runId: 'run_1',
    attemptId: 'att_2',
    executionId: null,
    testResultId: null,
    name: 'shot.png',
    mime: 'image/png',
    size: upload.size,
    sha256: upload.sha256,
    originalSha256: upload.originalSha256,
    origin: 'upload',
    redaction: upload.redaction,
    availability: 'available',
    createdAt: 'x',
    createdBy: 'dana',
    retainUntil: null,
    expiredAt: null,
    storageKey: upload.storageKey,
  })
  await ingestReport(
    { store, evidence, artifacts, trace: inspector.trace, evidenceRoots: [] },
    {
      run: makeRun(),
      format: 'generic',
      body,
      attemptId: 'att_2',
      manifest: [{ path: 'out/shot.png', artifactId: 'art_up' }],
      idempotencyKey: null,
      submitter: { kind: 'manual', id: 'tok', name: 'dana', role: 'owner', actor: 'dana (owner)' },
    },
  )
})

const build = async () =>
  (await buildEvidenceV2(
    { state: store.get(), audit: inspector.audit, trace: inspector.trace, evidence, artifacts },
    'run_1',
    new Date('2026-02-01T00:00:00Z'),
  ))!
const bytesOf = (folder: ArtifactStore) => async (artifact: { sha256: string }) => {
  try {
    return createHash('sha256')
      .update(await folder.read(artifact.sha256))
      .digest('hex')
  } catch {
    return null
  }
}

describe('export v2', () => {
  it('carries the run, its historical snapshot, every attempt, its own audit events and a global chain verdict', async () => {
    const bundle = await build()
    expect(bundle.schema).toBe(2)
    expect(bundle.snapshot).toMatchObject({ available: true, hash: 'a'.repeat(64) })
    expect(bundle.attempts.map((a) => a.id)).toEqual(['att_1'])
    expect(bundle.audit.filter((e) => e.runId === 'run_1').length).toBeGreaterThanOrEqual(4)
    expect(bundle.audit.every((e) => e.runId === 'run_1')).toBe(true)
    expect(bundle.audit.map((e) => e.seq)).toEqual([...bundle.audit.map((e) => e.seq)].sort((a, b) => a - b))
    expect(bundle.auditChain).toMatchObject({ ok: true })
    expect(bundle.auditChain.total).toBeGreaterThan(bundle.audit.length)
    expect(bundle.auditChain.head!.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(bundle.tests.results).toHaveLength(1)
    expect(bundle.failures.map((f) => f.category)).toEqual(
      expect.arrayContaining(['test_assertion', 'agent_execution']),
    )
    expect(bundle.artifacts[0]).toMatchObject({ id: 'art_up', sha256: artifactSha, integrity: 'intact' })
    expect(bundle.retention.auditDeletion).toBe('never')
    expect(bundle.limits.join(' ')).toMatch(/tamper-evident, not tamper-proof/)
    expect(bundle.trace).toMatchObject({ truncated: false })
    expect(bundle.trace.total).toBe(bundle.trace.included)
  })

  it('carries the effort ledger and breaks the digest if its token figures are edited', async () => {
    const bundle = await build()
    expect(bundle.ledger.runId).toBe('run_1')
    expect(bundle.ledger.usage.reported).toBe(false)
    expect(bundle.ledger.entries.some((entry) => entry.kind === 'attempt')).toBe(true)
    expect(bundle.limits.join(' ')).toMatch(/"unknown" means it reported none/)
    const edited = structuredClone(bundle)
    edited.ledger.usage.totalTokens = 1
    expect((await verifyBundleV2(edited)).digest.ok).toBe(false)
  })

  it('returns null for an unknown run and shows a legacy run as having no snapshot', async () => {
    expect(
      await buildEvidenceV2(
        { state: store.get(), audit: inspector.audit, trace: inspector.trace, evidence, artifacts },
        'nope',
      ),
    ).toBeNull()
    const legacy = (await buildEvidenceV2(
      { state: store.get(), audit: inspector.audit, trace: inspector.trace, evidence, artifacts },
      'run_legacy',
    ))!
    expect(legacy.snapshot).toEqual({ available: false, hash: null, value: null })
    const check = await verifyBundleV2(legacy)
    expect(check.coverage.reasons.join()).toMatch(/no configuration snapshot/)
  })

  it('verifies clean, and reports coverage gaps as a separate finding from validity', async () => {
    const bundle = await build()
    const result = await verifyBundleV2(bundle, { artifactHash: bytesOf(artifacts) })
    expect(result.digest.ok).toBe(true)
    expect(result.chain).toMatchObject({ ok: true, problems: [] })
    expect(result.artifacts).toMatchObject({ ok: true, checked: 1 })
    // Valid, yet not complete: one call never completed and one attachment was never supplied.
    expect(result.coverage.complete).toBe(false)
    expect(result.coverage.reasons.join('\n')).toMatch(/no recorded completion/)
    expect(result.coverage.reasons.join('\n')).toMatch(
      /attachment\(s\) were named by a report but never supplied/,
    )
  })

  it('detects an edited bundle: the digest breaks while the individual checks say which part', async () => {
    const bundle = await build()
    const edited = structuredClone(bundle)
    edited.run.task = 'something else'
    const a = await verifyBundleV2(edited)
    expect(a.digest.ok).toBe(false)
    expect(a.chain.ok).toBe(true)

    const forged = structuredClone(bundle)
    forged.audit[1].detail = 'rewritten after the fact'
    const b = await verifyBundleV2(forged)
    expect(b.digest.ok).toBe(false)
    expect(b.chain.ok).toBe(false)
    expect(b.chain.problems[0]).toContain(forged.audit[1].id)

    // Even with the digest recomputed to hide the edit, the chain still gives it away.
    const { sha256 } = await import('./hash.js')
    const { canonicalJson } = await import('./hash.js')
    const { integrity: _drop, ...body } = forged
    forged.integrity = { algorithm: 'sha256', digest: sha256(canonicalJson(body)) }
    const c = await verifyBundleV2(forged)
    expect(c.digest.ok).toBe(true)
    expect(c.chain.ok).toBe(false)
  })

  it('detects an artifact altered, and one missing, after export', async () => {
    const bundle = await build()
    await writeFile(artifacts.pathFor(artifactSha), 'swapped')
    const altered = await verifyBundleV2(bundle, { artifactHash: bytesOf(artifacts) })
    expect(altered.artifacts).toMatchObject({ ok: false, mismatched: ['art_up'] })
    expect(altered.digest.ok).toBe(true)
    const elsewhere = await verifyBundleV2(bundle, {
      artifactHash: bytesOf(new ArtifactStore(join(dir, 'empty'))),
    })
    expect(elsewhere.artifacts).toMatchObject({ ok: false, missing: ['art_up'] })
    const notChecked = await verifyBundleV2(bundle)
    expect(notChecked.artifacts).toMatchObject({ ok: true, checked: 0 })
  })

  it('also catches an artifact whose record was edited to match swapped bytes', async () => {
    const bundle = await build()
    const swapped = Buffer.from('replacement bytes')
    const hash = createHash('sha256').update(swapped).digest('hex')
    const edited = structuredClone(bundle)
    edited.artifacts[0].sha256 = hash
    const result = await verifyBundleV2(edited, {
      artifactHash: async () => createHash('sha256').update('whatever is on disk').digest('hex'),
    })
    expect(result.digest.ok).toBe(false)
    expect(result.artifacts.ok).toBe(false)
  })

  it('compares the chain head with one trusted earlier: newer is fine, a different history is not', async () => {
    const bundle = await build()
    const head = bundle.auditChain.head!
    expect(
      (await verifyBundleV2(bundle, { trustedHead: { seq: head.seq, hash: head.hash } })).chain
        .matchesTrustedHead,
    ).toBe(true)
    expect(
      (await verifyBundleV2(bundle, { trustedHead: { seq: head.seq - 1, hash: 'whatever' } })).chain
        .matchesTrustedHead,
    ).toBe(true)
    const other = await verifyBundleV2(bundle, { trustedHead: { seq: head.seq, hash: 'f'.repeat(64) } })
    expect(other.chain.matchesTrustedHead).toBe(false)
    expect(other.chain.ok).toBe(false)
    const rolledBack = await verifyBundleV2(bundle, { trustedHead: { seq: head.seq + 5, hash: 'x' } })
    expect(rolledBack.chain.matchesTrustedHead).toBe(false)
  })

  it('names the content of an expired artifact as no longer kept, rather than failing verification', async () => {
    evidence.setAvailability('art_up', 'expired', 'x')
    const result = await verifyBundleV2(await build(), { artifactHash: bytesOf(artifacts) })
    expect(result.artifacts).toMatchObject({ ok: true, notKept: ['art_up'] })
    expect(result.coverage.reasons.join()).toMatch(/no longer kept/)
  })

  it('states when trace events were removed under retention', async () => {
    store.database
      .prepare(
        "INSERT INTO trace_retention (run_id, deleted, before, at) VALUES ('run_1', 12, '2026-01-02T00:00:00Z', 'x')",
      )
      .run()
    const result = await verifyBundleV2(await build())
    expect(result.coverage.reasons.join()).toMatch(
      /12 trace event\(s\) were removed under the retention policy/,
    )
  })
})

describe('backup and restore rehearsal', () => {
  it('copies a live database consistently, verifies the copy, and restores into a working Tower', async () => {
    const copy = join(dir, 'backups', 'tower.bak.db')
    const report = await backupDatabase(file, copy)
    expect(report).toMatchObject({ integrityCheck: 'ok', auditChainOk: true })
    expect(report.schemaVersion).toBeGreaterThanOrEqual(6)
    expect(report.counts.runs).toBe(2)
    expect(report.counts.auditEvents).toBeGreaterThan(3)
    expect(report.counts.traceEvents).toBeGreaterThan(5)
    expect(report.counts.artifacts).toBe(1)

    // Restore = open the copy with a fresh Tower: state, audit chain and evidence all come back.
    const restored = new SqliteTowerStore(copy, seed)
    expect(restored.migration.applied).toEqual([])
    const state = await restored.load()
    expect(state.runs.map((r) => r.id).sort()).toEqual(['run_1', 'run_legacy'])
    const again = await buildEvidenceV2(
      {
        state,
        audit: createInspector(restored.database).audit,
        trace: createInspector(restored.database).trace,
        evidence: new EvidenceRepository(restored.database),
        artifacts,
      },
      'run_1',
    )
    expect(again!.auditChain.ok).toBe(true)
    expect((await verifyBundleV2(again!, { artifactHash: bytesOf(artifacts) })).artifacts.ok).toBe(true)
    restored.close()
  })

  it('refuses to overwrite a backup or back up something that is not there', async () => {
    const copy = join(dir, 'x.bak')
    await backupDatabase(file, copy)
    await expect(backupDatabase(file, copy)).rejects.toThrow(/already exists/)
    await expect(backupDatabase(join(dir, 'missing.db'), join(dir, 'y.bak'))).rejects.toThrow(/No database/)
    expect(existsSync(join(dir, 'y.bak'))).toBe(false)
  })

  it('reports a damaged audit chain in the copy instead of calling it good', async () => {
    store.database.exec('DROP TRIGGER audit_no_update')
    store.database
      .prepare("UPDATE audit SET json = json_set(json, '$.detail', 'tampered') WHERE rowid = 2")
      .run()
    const copy = join(dir, 'damaged.bak')
    const report = await backupDatabase(file, copy)
    expect(report.auditChainOk).toBe(false)
    expect(report.auditChainProblems.length).toBeGreaterThan(0)
    expect(inspectDatabase(copy).auditChainOk).toBe(false)
  })

  it('verifies the bundle file the same after a JSON round trip', async () => {
    const roundTripped = JSON.parse(JSON.stringify(await build())) as EvidenceBundleV2
    expect((await verifyBundleV2(roundTripped)).digest.ok).toBe(true)
    expect(await readFile(file)).toBeTruthy()
  })
})
