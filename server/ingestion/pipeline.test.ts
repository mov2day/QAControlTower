// @vitest-environment node
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Run, TowerState } from '../../src/types.js'
import { verifyAuditChain } from '../audit.js'
import { ArtifactStore } from '../artifact-store.js'
import { buildFailures } from '../failures.js'
import { createInspector, type Inspector } from '../inspector.js'
import { EvidenceRepository } from '../evidence-repo.js'
import { SqliteTowerStore } from '../sqlite-store.js'
import { ingestReport, IngestionRejected, type IngestDeps, type Submitter } from './pipeline.js'

const seed = (): TowerState => ({ bindings: [], runs: [], audit: [], settings: { repositoryRoots: [] } })
const PLAYWRIGHT = readFileSync(join(import.meta.dirname, 'fixtures', 'playwright-1.63.json'), 'utf8')
const owner: Submitter = { kind: 'manual', id: 'tok_o', name: 'dana', role: 'owner', actor: 'dana (owner)' }
const producer: Submitter = { kind: 'producer', id: 'cred_1', name: 'ci', role: null, actor: 'producer ci' }
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 7),
])

const stage = (name: 'implement' | 'execute', attemptId: string, over: Partial<Run['stages'][number]> = {}) =>
  ({
    stage: name,
    agentId: name,
    status: 'passed',
    sessionId: null,
    attemptId,
    startedAt: '2026-01-01T00:00:00Z',
    endedAt: '2026-01-01T00:01:00Z',
    output: '',
    diff: '',
    denials: [],
    commands: [],
    flags: [],
    autoReviews: [],
    review: null,
    error: null,
    ...over,
  }) as Run['stages'][number]

const baseRun = (over: Partial<Run> = {}): Run =>
  ({
    id: 'run_1',
    bindingId: 'bnd_1',
    repositoryPath: '/r',
    repositoryName: 'shop',
    policyVersion: 1,
    task: 'task',
    status: 'running',
    stages: [stage('execute', 'att_2')],
    attempts: [
      {
        id: 'att_1',
        stage: stage('execute', 'att_1', { commands: [{ command: 'npm test', exit: 1, output: '' }] }),
        ordinal: 1,
        cause: 'initial',
        previousAttemptId: null,
        supersededBy: 'repair',
        archivedAt: '2026-01-01T00:30:00Z',
      },
    ],
    repairs: [],
    escalation: null,
    startedAt: '2026-01-01T00:00:00Z',
    endedAt: null,
    snapshot: {
      schema: 1,
      hash: 'a'.repeat(64),
      capturedAt: 'x',
      bindingId: 'bnd_1',
      policyVersion: 1,
      compilerVersion: 9,
      deployedAt: null,
      instructions: [],
      skills: [],
      verificationOk: true,
      orgPolicyHash: '',
      configHash: null,
      defaultModel: null,
      agents: [],
      pipeline: [{ stage: 'execute', agentId: 'executer', enabled: true, review: 'off', autoReview: false }],
      budgets: { maxRunMinutes: 5, maxRepairAttempts: 2 },
    },
    ...over,
  }) as unknown as Run

let store: SqliteTowerStore
let inspector: Inspector
let deps: IngestDeps
let evidence: EvidenceRepository
let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ct-ingest-'))
  store = new SqliteTowerStore(':memory:', seed)
  await store.load()
  inspector = createInspector(store.database)
  evidence = new EvidenceRepository(store.database)
  deps = {
    store,
    evidence,
    artifacts: new ArtifactStore(join(dir, 'artifacts')),
    trace: inspector.trace,
    evidenceRoots: [join(dir, 'evidence')],
  }
})

const withRun = async (run: Run) => {
  await store.update((state) => void state.runs.push(run))
  return run
}
const generic = (tests: unknown[]) => JSON.stringify({ schema: 1, framework: 'runner', tests })
const submit = (run: Run, over: Partial<Parameters<typeof ingestReport>[1]> = {}) =>
  ingestReport(deps, {
    run,
    format: 'generic',
    body: generic([{ name: 'a', status: 'passed' }]),
    attemptId: 'att_2',
    manifest: [],
    idempotencyKey: null,
    submitter: owner,
    ...over,
  })

describe('accepting a report', () => {
  it('stores results, failures, the receipt, an audit event and a trace event together', async () => {
    const run = await withRun(baseRun())
    const { receipt, execution } = await submit(run, { format: 'playwright', body: PLAYWRIGHT })
    expect(receipt).toMatchObject({
      outcome: 'accepted',
      accepted: 26,
      format: 'playwright',
      producer: 'dana (owner)',
    })
    expect(execution!.counts).toMatchObject({ total: 26, passed: 4, skipped: 2 })
    expect(evidence.allResultsForRun('run_1')).toHaveLength(26)
    expect(evidence.receiptsForRun('run_1')).toHaveLength(1)

    const audit = store.get().audit[0]
    expect(audit).toMatchObject({
      ruleId: 'EVIDENCE-IMPORTED',
      actorId: 'tok_o',
      actorRole: 'owner',
      correlationId: receipt.id,
    })
    expect(verifyAuditChain(store.get().audit).ok).toBe(true)
    const trace = inspector.trace.forRun('run_1', { category: 'evidence' }).events
    expect(trace).toHaveLength(1)
    expect(trace[0].payload).toMatchObject({ receiptId: receipt.id, runStatusAtReceipt: 'running' })
  })

  it('makes one failure per test that ended failing, with the right categories, and none for tests that passed on retry', async () => {
    const run = await withRun(baseRun())
    await submit(run, { format: 'playwright', body: PLAYWRIGHT })
    const failures = evidence.failuresForRun('run_1')
    // 4 failing tests per project (discount, refused, timeout) = 3 x 2 projects.
    expect(failures).toHaveLength(6)
    const byTitle = (title: string) => failures.filter((f) => f.title.startsWith(`cart totals › ${title}`))
    expect(byTitle('applies a discount').map((f) => f.category)).toEqual(['test_assertion', 'test_assertion'])
    expect(byTitle('connection refused').map((f) => f.category)).toEqual([
      'test_environment',
      'test_environment',
    ])
    expect(byTitle('times out').map((f) => f.category)).toEqual(['unknown', 'unknown'])
    expect(byTitle('flaky one')).toHaveLength(0)
    expect(byTitle('applies a discount')[0].observation).toContain('on all 3 tries')
    expect(byTitle('connection refused')[0].inference).toMatch(/not a diagnosis/)
    expect(byTitle('applies a discount')[0].inference).toBeNull()
    // The same failure in two projects shares no fingerprint across projects but groups across runs.
    const [a, b] = byTitle('applies a discount')
    expect(a.fingerprint).not.toBe(b.fingerprint)
  })

  it('treats an identical resubmission as the same import and a reused key with new content as a conflict', async () => {
    const run = await withRun(baseRun())
    const first = await submit(run, { idempotencyKey: 'ci-build-41' })
    const again = await submit(run, { idempotencyKey: 'ci-build-41' })
    expect(again.replay).toBe(true)
    expect(again.receipt.id).toBe(first.receipt.id)
    expect(evidence.allResultsForRun('run_1')).toHaveLength(1)
    const auto = await submit(run)
    const autoAgain = await submit(run)
    expect(autoAgain.replay).toBe(true)
    expect(autoAgain.receipt.id).toBe(auto.receipt.id)
    await expect(
      submit(run, { idempotencyKey: 'ci-build-41', body: generic([{ name: 'other', status: 'failed' }]) }),
    ).rejects.toMatchObject({ status: 409 })
    expect(evidence.allResultsForRun('run_1')).toHaveLength(2)
  })

  it('refuses an attempt that is not this run’s, and keeps nothing', async () => {
    const run = await withRun(baseRun())
    await expect(submit(run, { attemptId: 'att_of_another_run' })).rejects.toMatchObject({ status: 400 })
    expect(evidence.receiptsForRun('run_1')).toEqual([])
  })
})

describe('rejecting a report', () => {
  it.each([
    ['malformed JSON', 'generic' as const, '{not json'],
    ['a wrong schema', 'generic' as const, '{"schema":9,"framework":"x","tests":[]}'],
    [
      'an entity-declaring XML',
      'junit' as const,
      '<!DOCTYPE a [<!ENTITY x "y">]><testsuite><testcase name="&x;"/></testsuite>',
    ],
    ['a non-Playwright document', 'playwright' as const, '{"hello":1}'],
  ])('leaves only a rejected receipt for %s, and the run untouched', async (_label, format, body) => {
    const run = await withRun(baseRun())
    const before = JSON.stringify(store.get().runs[0])
    await expect(submit(run, { format, body })).rejects.toBeInstanceOf(IngestionRejected)
    const receipts = evidence.receiptsForRun('run_1')
    expect(receipts).toHaveLength(1)
    expect(receipts[0]).toMatchObject({ outcome: 'rejected', accepted: 0, executionId: null })
    expect(receipts[0].reason).toBeTruthy()
    expect(evidence.allResultsForRun('run_1')).toEqual([])
    expect(evidence.failuresForRun('run_1')).toEqual([])
    expect(JSON.stringify(store.get().runs[0])).toBe(before)
    expect(store.get().audit[0]).toMatchObject({ ruleId: 'EVIDENCE-REJECTED' })
    const derived = buildFailures({ run, stored: [], results: [], receipts, coverage: null }).find(
      (f) => f.category === 'evidence_ingestion',
    )
    expect(derived?.observation).toBe(receipts[0].reason)
  })

  it('rejects an oversized report without parsing it', async () => {
    const run = await withRun(baseRun())
    await expect(submit(run, { body: 'x'.repeat(21 * 1024 * 1024) })).rejects.toMatchObject({ status: 413 })
  })

  it('rolls everything back if the transaction fails, leaving no half-imported evidence', async () => {
    const run = await withRun(baseRun())
    store.database.exec(
      "CREATE TRIGGER no_failures BEFORE INSERT ON failure_records BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    )
    await expect(
      submit(run, {
        body: generic([{ name: 'a', status: 'failed', error: { message: 'expect(x).toBe(y)' } }]),
      }),
    ).rejects.toThrow(/could not be saved/)
    expect(evidence.receiptsForRun('run_1')).toEqual([])
    expect(evidence.allResultsForRun('run_1')).toEqual([])
    expect(evidence.executionsForRun('run_1')).toEqual([])
    expect(store.get().audit.some((e) => e.ruleId === 'EVIDENCE-IMPORTED')).toBe(false)
    expect(inspector.trace.forRun('run_1', { category: 'evidence' }).events).toEqual([])
  })
})

describe('storage pressure', () => {
  it('rejects the whole import with 507 instead of quietly dropping attachments', async () => {
    const run = await withRun(baseRun())
    deps.artifacts = new ArtifactStore(join(dir, 'full'), async () => 1024, 256 * 1024 * 1024)
    const body = generic([{ name: 'a', status: 'passed', attachments: [{ name: 'note', path: 'p' }] }])
    const manifestLocal = [{ path: 'p', localPath: 'x.png' }]
    await mkdir(join(dir, 'evidence'), { recursive: true })
    await writeFile(join(dir, 'evidence', 'x.png'), PNG)
    await expect(submit(run, { body, manifest: manifestLocal })).rejects.toMatchObject({ status: 507 })
    expect(evidence.allResultsForRun('run_1')).toEqual([])
    expect(evidence.receiptsForRun('run_1')[0]).toMatchObject({ outcome: 'rejected' })
    expect(evidence.receiptsForRun('run_1')[0].reason).toMatch(/nearly full/)
  })
})

describe('governance', () => {
  it('never changes the run’s outcome, whatever the report says', async () => {
    const failed = await withRun(
      baseRun({ id: 'run_failed', status: 'failed', endedAt: '2026-01-01T01:00:00Z' }),
    )
    await submit(failed, { body: generic([{ name: 'a', status: 'passed' }]) })
    expect(store.get().runs.find((r) => r.id === 'run_failed')!.status).toBe('failed')

    const passed = await withRun(
      baseRun({ id: 'run_passed', status: 'passed', endedAt: '2026-01-01T01:00:00Z' }),
    )
    await submit(passed, {
      body: generic([{ name: 'a', status: 'failed', error: { message: 'expect(1).toBe(2)' } }]),
    })
    expect(store.get().runs.find((r) => r.id === 'run_passed')!.status).toBe('passed')

    const gated = await withRun(
      baseRun({
        id: 'run_gated',
        status: 'awaiting_review',
        stages: [stage('execute', 'att_2', { status: 'awaiting_review' })],
      }),
    )
    await submit(gated, { body: generic([{ name: 'a', status: 'passed' }]) })
    const after = store.get().runs.find((r) => r.id === 'run_gated')!
    expect(after.status).toBe('awaiting_review')
    expect(after.stages[0].status).toBe('awaiting_review')
    expect(after.stages[0].review).toBeNull()
  })

  it('keeps late evidence’s arrival time and the review context it arrived into', async () => {
    const run = await withRun(
      baseRun({
        status: 'passed',
        endedAt: '2026-01-01T01:00:00Z',
        stages: [
          stage('execute', 'att_2', {
            review: { decision: 'approved', note: 'ok', at: 'x' },
            autoReviews: [{ round: 1, verdict: 'pass' } as never],
          }),
        ],
      }),
    )
    const { receipt } = await submit(run)
    expect(receipt.context).toMatchObject({
      runStatus: 'passed',
      runEnded: true,
      reviewsAtReceipt: [{ stage: 'execute', autoReview: 'pass', human: 'approved' }],
    })
    expect(Date.parse(receipt.receivedAt)).toBeGreaterThan(Date.parse('2026-01-01T01:00:00Z'))
    expect(store.get().audit[0].detail).toMatch(/Received after the run finished or was reviewed/)
    expect(inspector.trace.forRun('run_1', { category: 'evidence' }).events[0]).toMatchObject({
      source: 'operator',
      payload: { late: true },
    })
  })

  it('marks producer imports as such', async () => {
    const run = await withRun(baseRun())
    const { execution } = await submit(run, { submitter: producer })
    expect(execution!.source).toBe('producer')
    expect(inspector.trace.forRun('run_1', { category: 'evidence' }).events[0].source).toBe('ingestion')
  })
})

describe('attachments', () => {
  it('keeps embedded and manifest-referenced files, links them to results and records the rest as missing', async () => {
    const run = await withRun(baseRun())
    const upload = await deps.artifacts.stageBuffer(PNG, 1_000_000)
    const stored = await deps.artifacts.commit(upload, { mime: 'image/png' })
    evidence.insertArtifact({
      id: 'art_up',
      bindingId: 'bnd_1',
      runId: 'run_1',
      attemptId: 'att_2',
      executionId: null,
      testResultId: null,
      name: 'shot.png',
      mime: 'image/png',
      size: stored.size,
      sha256: stored.sha256,
      originalSha256: stored.originalSha256,
      origin: 'upload',
      redaction: stored.redaction,
      availability: 'available',
      createdAt: 'x',
      createdBy: 'dana',
      retainUntil: null,
      expiredAt: null,
      storageKey: stored.storageKey,
    })

    const body = generic([
      {
        name: 'by hash',
        status: 'failed',
        error: { message: 'boom' },
        attachments: [
          { name: 'screenshot', sha256: stored.sha256 },
          { name: 'ghost', path: 'out/ghost.png' },
        ],
      },
      { name: 'by manifest', status: 'passed', attachments: [{ name: 'trace', path: 'out/shot.png' }] },
    ])
    const { execution } = await submit(run, {
      body,
      manifest: [{ path: 'out/shot.png', artifactId: 'art_up' }],
    })
    const results = evidence.allResultsForRun('run_1')
    const hash = results.find((r) => r.name === 'by hash')!
    expect(hash.attachments[0]).toMatchObject({ name: 'screenshot', artifactId: 'art_up', missing: null })
    expect(hash.attachments[1]).toMatchObject({ name: 'ghost', artifactId: null })
    expect(hash.attachments[1].missing).toMatch(/names out\/ghost\.png, but no file was supplied/)
    expect(results.find((r) => r.name === 'by manifest')!.attachments[0].artifactId).toBe('art_up')
    expect(evidence.artifact('art_up')!.executionId).toBe(execution!.id)
  })

  it('stores a Playwright inline attachment as an artifact and the path-only ones as missing', async () => {
    const run = await withRun(baseRun())
    await submit(run, { format: 'playwright', body: PLAYWRIGHT })
    const artifacts = evidence.artifactsForRun('run_1')
    expect(artifacts.length).toBeGreaterThan(0)
    expect(artifacts.every((a) => a.origin === 'inline' && a.mime === 'text/plain')).toBe(true)
    const withMissing = evidence
      .allResultsForRun('run_1')
      .flatMap((r) => r.attachments)
      .filter((a) => a.missing)
    expect(withMissing.length).toBeGreaterThan(0)
    expect(withMissing[0].missing).toMatch(/no file was supplied/)
  })

  it('does not read a path the report names, but reads one an operator maps under a configured folder', async () => {
    const run = await withRun(baseRun())
    await mkdir(join(dir, 'evidence', 'out'), { recursive: true })
    await writeFile(join(dir, 'evidence', 'out', 'shot.png'), PNG)
    await writeFile(join(dir, 'secret.txt'), 'outside the folder')
    const body = generic([
      {
        name: 'a',
        status: 'passed',
        attachments: [
          { name: 'shot', path: '/etc/passwd' },
          { name: 'shot2', path: 'x/y.png' },
        ],
      },
    ])

    const unmapped = await submit(run, { body })
    expect(evidence.artifactsForRun('run_1')).toEqual([])
    expect(unmapped.receipt.warnings).toEqual([])

    const mapped = await submit(run, { body, manifest: [{ path: 'x/y.png', localPath: 'out/shot.png' }] })
    expect(mapped.replay).toBe(false)
    expect(evidence.artifactsForRun('run_1')).toHaveLength(1)
    expect(evidence.artifactsForRun('run_1')[0]).toMatchObject({ origin: 'local', mime: 'image/png' })

    const escape = await submit(run, {
      body: generic([{ name: 'b', status: 'passed', attachments: [{ name: 'p', path: 'esc' }] }]),
      manifest: [{ path: 'esc', localPath: '../secret.txt' }],
    })
    expect(escape.receipt.warnings.join()).toMatch(/not kept/)
    expect(evidence.artifactsForRun('run_1')).toHaveLength(1)

    const asProducer = await submit(run, {
      body: generic([{ name: 'c', status: 'passed', attachments: [{ name: 'p', path: 'prod' }] }]),
      manifest: [{ path: 'prod', localPath: 'out/shot.png' }],
      submitter: producer,
    })
    expect(asProducer.receipt.warnings.join()).toMatch(/Only a signed-in operator/)
  })

  it('ignores a manifest or hash that points at another run’s artifact', async () => {
    const run = await withRun(baseRun())
    evidence.insertArtifact({
      id: 'art_other',
      bindingId: 'bnd_1',
      runId: 'run_other',
      attemptId: null,
      executionId: null,
      testResultId: null,
      name: 'x.png',
      mime: 'image/png',
      size: 1,
      sha256: 'b'.repeat(64),
      originalSha256: null,
      origin: 'upload',
      redaction: { applied: false, markers: 0, policy: 1 },
      availability: 'available',
      createdAt: 'x',
      createdBy: 'd',
      retainUntil: null,
      expiredAt: null,
      storageKey: 'b'.repeat(64),
    })
    await submit(run, {
      body: generic([
        {
          name: 'a',
          status: 'passed',
          attachments: [
            { name: 's', artifactId: 'art_other' },
            { name: 't', sha256: 'b'.repeat(64) },
          ],
        },
      ]),
    })
    const attachments = evidence.allResultsForRun('run_1')[0].attachments
    expect(attachments.map((a) => a.artifactId)).toEqual([null, null])
  })
})

describe('failures over time', () => {
  const failingBody = generic([
    { name: 'applies discount', suite: 'cart', status: 'failed', error: { message: 'expect(90).toBe(95)' } },
  ])
  const passingBody = generic([{ name: 'applies discount', suite: 'cart', status: 'passed' }])

  it('stays open until a later attempt passes the same test, then waits for the required reviews', async () => {
    const run = await withRun(
      baseRun({
        snapshot: {
          ...baseRun().snapshot!,
          pipeline: [
            { stage: 'execute', agentId: 'e', enabled: true, review: 'blocking', autoReview: false },
          ],
        } as Run['snapshot'],
      }),
    )
    await submit(run, { attemptId: 'att_1', body: failingBody })
    const compute = () =>
      buildFailures({
        run: store.get().runs[0],
        stored: evidence.failuresForRun('run_1'),
        results: evidence.allResultsForRun('run_1'),
        receipts: evidence.receiptsForRun('run_1'),
        coverage: null,
      })
    const testFailure = () => compute().find((f) => f.source === 'test')!
    expect(testFailure().resolution).toBe('open')

    await submit(run, { attemptId: 'att_2', body: passingBody })
    expect(testFailure()).toMatchObject({
      resolution: 'verified_pending_review',
      resolvedBy: { attemptId: 'att_2' },
    })

    await store.update(
      (state) => void (state.runs[0].stages[0].review = { decision: 'approved', note: 'ok', at: 'x' }),
    )
    expect(testFailure().resolution).toBe('resolved')
  })

  it('never resolves a failure from a passing import of the same attempt or an earlier one', async () => {
    const run = await withRun(baseRun())
    await submit(run, { attemptId: 'att_2', body: failingBody })
    await submit(run, { attemptId: 'att_2', body: passingBody })
    await submit(run, { attemptId: 'att_1', body: passingBody })
    const failure = buildFailures({
      run: store.get().runs[0],
      stored: evidence.failuresForRun('run_1'),
      results: evidence.allResultsForRun('run_1'),
      receipts: [],
      coverage: null,
    }).find((f) => f.source === 'test')!
    expect(failure.resolution).toBe('open')
  })

  it('shows a non-zero command as an execution failure until a test report for that attempt explains it', async () => {
    const run = await withRun(baseRun())
    const stored = () => evidence.failuresForRun('run_1')
    const results = () => evidence.allResultsForRun('run_1')
    const before = buildFailures({
      run,
      stored: stored(),
      results: results(),
      receipts: [],
      coverage: null,
    }).find((f) => f.source === 'command')!
    expect(before).toMatchObject({ category: 'agent_execution', attemptId: 'att_1', refinedBy: null })
    expect(before.observation).toMatch(/execution failure/)
    await submit(run, { attemptId: 'att_1', body: failingBody })
    const after = buildFailures({
      run,
      stored: stored(),
      results: results(),
      receipts: [],
      coverage: null,
    }).find((f) => f.source === 'command')!
    expect(after.refinedBy).toBe(stored()[0].id)
    expect(after.observation).toMatch(/explains what failed/)
  })

  it('reports a missing exit code as unknown, and sorts the other categories apart', () => {
    const run = baseRun({
      stages: [
        stage('execute', 'att_2', {
          commands: [{ command: 'npm run lint', exit: null, output: '' }],
          error: 'Stage exceeded the budget',
          denials: [
            {
              at: '2026-01-01T00:00:30Z',
              tool: 'edit',
              ruleId: 'PATH-DENIED',
              target: 'src/x.ts',
              detail: '',
            },
          ],
        }),
      ],
    })
    const failures = buildFailures({
      run,
      stored: [],
      results: [],
      receipts: [],
      coverage: {
        total: 3,
        firstSeq: 1,
        lastSeq: 3,
        byCategory: {},
        incompleteCalls: [{ callId: 'c1', tool: 'bash', target: 'x', sessionId: 's' }],
        unresolved: 0,
        producers: [{ producerId: 'p', received: 5, gaps: [{ from: 3, to: 4 }], declaredLost: [] }],
        caveats: [],
      },
    })
    const categories = failures.map((f) => `${f.source}:${f.category}`)
    expect(categories).toEqual(
      expect.arrayContaining([
        'command:agent_execution',
        'stage:agent_execution',
        'policy:policy_denial',
        'capture:tower_system',
      ]),
    )
    expect(failures.find((f) => f.title.includes('no exit code'))!.observation).toMatch(/unknown/)
    expect(failures.find((f) => f.category === 'policy_denial')!.observation).toMatch(
      /not an application or test failure/,
    )
    expect(failures.filter((f) => f.category === 'tower_system')).toHaveLength(2)
    expect(new Set(failures.map((f) => f.id)).size).toBe(failures.length)
  })

  it('counts how many runs of a repository share a fingerprint without merging retries', async () => {
    const run1 = await withRun(baseRun())
    const run2 = await withRun(baseRun({ id: 'run_2' }))
    await submit(run1, { body: failingBody })
    await submit(run2, { body: failingBody })
    const fingerprint = evidence.failuresForRun('run_1')[0].fingerprint
    expect(evidence.failuresForRun('run_2')[0].fingerprint).toBe(fingerprint)
    expect(evidence.fingerprintReach('bnd_1', fingerprint)).toEqual({ runs: 2, occurrences: 2 })
    expect(evidence.fingerprintReach('bnd_other', fingerprint)).toEqual({ runs: 0, occurrences: 0 })
  })
})

describe('producer credentials', () => {
  it('authenticates only unexpired, unrevoked tokens and keeps their scope', () => {
    const { token, credential } = evidence.createCredential({
      label: 'ci',
      bindingId: 'bnd_1',
      runId: 'run_1',
      attemptId: 'att_2',
      createdBy: 'dana',
      ttlMinutes: 30,
    })
    expect(token).toMatch(/^ctp_/)
    expect(evidence.authenticate(token)).toMatchObject({
      id: credential.id,
      runId: 'run_1',
      attemptId: 'att_2',
      bindingId: 'bnd_1',
    })
    expect(evidence.authenticate('ctp_wrong')).toBeNull()
    expect(evidence.authenticate(token, new Date(Date.now() + 31 * 60_000))).toBeNull()
    expect(evidence.revokeCredential(credential.id, 'run_other')).toBe(false)
    expect(evidence.revokeCredential(credential.id, 'run_1')).toBe(true)
    expect(evidence.authenticate(token)).toBeNull()
    expect(
      store.database.prepare('SELECT token_hash FROM ingestion_credentials').get()?.token_hash,
    ).not.toContain(token)
  })
})
