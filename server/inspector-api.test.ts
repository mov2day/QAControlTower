// @vitest-environment node
import { createHmac } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { TestHistory, Binding, Run, StageRun, TowerState } from '../src/types.js'
import { appendAudit } from './audit.js'
import type { EvidenceBundleV2 } from './export-v2.js'
import { createInspector } from './inspector.js'
import { signPluginRequest } from './security.js'
import { SqliteTowerStore } from './sqlite-store.js'
import { FakeProducer } from './testing/fake-producer.js'

const ADMIN = 'ct_inspector_admin'
let child: ChildProcess
let base = ''
let dataDir = ''

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => resolve(port))
    })
  })

const api = (path: string, init: RequestInit & { token?: string | null } = {}) => {
  const { token = ADMIN, ...rest } = init
  return fetch(`${base}${path}`, {
    ...rest,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  })
}

const stage = (name: StageRun['stage'], output: string, attemptId: string): StageRun => ({
  stage: name,
  agentId: name === 'execute' ? 'executer' : 'implementer',
  status: 'passed',
  sessionId: `ses_${attemptId}`,
  attemptId,
  startedAt: '2026-01-01T00:00:00Z',
  endedAt: '2026-01-01T00:01:00Z',
  output,
  diff: '',
  denials: [],
  commands: [],
  flags: [],
  review: null,
  error: null,
})

const seedDatabase = async (file: string) => {
  const state: TowerState = { bindings: [], runs: [], audit: [], settings: { repositoryRoots: [dataDir] } }
  const store = new SqliteTowerStore(file, () => state)
  await store.load()
  const binding = (id: string) =>
    ({
      id,
      repositoryName: id,
      repositoryPath: join(dataDir, id),
      status: 'published',
      policyVersion: 2,
      agents: [],
      pipeline: [],
      budgets: { maxRunMinutes: 5, maxRepairAttempts: 1 },
      reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
      revokedSkills: [],
      lastDeployment: null,
    }) as unknown as Binding
  const run = (id: string, withSnapshot: boolean): Run =>
    ({
      id,
      bindingId: 'bnd_seed',
      repositoryPath: '/r',
      repositoryName: 'seed',
      policyVersion: 2,
      task: 'seeded task',
      status: 'passed',
      stages: [stage('execute', 'second try', 'att_2')],
      attempts: [
        {
          id: 'att_1',
          stage: stage('execute', 'first try', 'att_1'),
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
      endedAt: '2026-01-01T01:00:00Z',
      ...(withSnapshot
        ? {
            snapshot: {
              schema: 1,
              hash: 'a'.repeat(64),
              capturedAt: 'x',
              bindingId: 'bnd_seed',
              policyVersion: 2,
              compilerVersion: 9,
              deployedAt: 'then',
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
          }
        : {}),
    }) as unknown as Run
  await store.update((s) => {
    s.bindings.push(binding('bnd_seed'), binding('bnd_other'))
    const live = (id: string, status: string, stageStatus: string) =>
      ({
        ...run(id, true),
        status,
        endedAt: null,
        stages: [{ ...stage('execute', 'x', `att_${id}`), status: stageStatus }],
        attempts: [],
      }) as unknown as Run
    s.runs.unshift(
      run('run_legacy', false),
      run('run_seed', true),
      live('run_gate', 'awaiting_review', 'awaiting_review'),
      live('run_flying', 'running', 'running'),
      live('run_gate2', 'awaiting_review', 'awaiting_review'),
    )
    for (let i = 0; i < 4; i++)
      appendAudit(s, {
        kind: i % 2 ? 'deny' : 'system',
        title: `audit ${i}`,
        detail: '',
        bindingId: 'bnd_seed',
        runId: 'run_seed',
        stage: null,
        policyVersion: 2,
        ruleId: i % 2 ? 'PATH-DENIED' : null,
        actor: i < 2 ? 'alice' : 'bob',
      })
  })
  const inspector = createInspector(store.database)
  inspector.links.link({
    sessionId: 'ses_att_2',
    bindingId: 'bnd_seed',
    runId: 'run_seed',
    attemptId: 'att_2',
    stage: 'execute',
    agentId: 'executer',
    parentSessionId: null,
    source: 'tower',
  })
  const producer = new FakeProducer({ sessionId: 'ses_att_2', agentId: 'executer' })
  inspector.trace.recordTower({
    category: 'run',
    status: 'started',
    summary: 'Run accepted',
    bindingId: 'bnd_seed',
    runId: 'run_seed',
  })
  inspector.trace.ingest('bnd_seed', producer.batch(producer.scenario()))
  store.close()
}

beforeAll(async () => {
  const port = await freePort()
  base = `http://127.0.0.1:${port}`
  dataDir = await mkdtemp(join(tmpdir(), 'ct-inspector-'))
  await seedDatabase(join(dataDir, 'tower.db'))
  child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    env: {
      ...process.env,
      PORT: String(port),
      CT_DATA_FILE: join(dataDir, 'tower.db'),
      CT_API_TOKEN: ADMIN,
      CT_REPOSITORY_ROOTS: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Tower did not start')), 20_000)
    child.stdout!.on('data', (chunk: Buffer) => {
      if (String(chunk).includes('listening')) {
        clearTimeout(timer)
        resolve()
      }
    })
    child.on('exit', () => reject(new Error('Tower exited early')))
  })
}, 30_000)

afterAll(() => void child?.kill('SIGTERM'))

const secretFor = async (bindingId: string) => {
  const auth = JSON.parse(await readFile(join(dataDir, 'auth.json'), 'utf8')) as { signingKey: string }
  return createHmac('sha256', auth.signingKey).update(`plugin:${bindingId}`).digest('hex')
}

const postEvents = async (bindingId: string, body: unknown, secret?: string) => {
  const text = JSON.stringify(body)
  const timestamp = String(Date.now())
  const path = '/api/plugin/events'
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-ct-binding': bindingId,
      'x-ct-timestamp': timestamp,
      ...(secret ? { 'x-ct-signature': signPluginRequest(secret, timestamp, 'POST', path, text) } : {}),
    },
    body: text,
  })
}

describe('run inspector reads', () => {
  it('returns a run with its event count and coverage, and storage health on /api/state', async () => {
    const detail = (await (await api('/api/runs/run_seed')).json()) as {
      run: Run
      events: number
      inspector: boolean
      coverage: { incompleteCalls: { callId: string }[] }
    }
    expect(detail.run.id).toBe('run_seed')
    expect(detail.inspector).toBe(true)
    expect(detail.events).toBeGreaterThan(5)
    expect(detail.coverage.incompleteCalls.map((c) => c.callId)).toEqual(['call-6'])
    expect((await api('/api/runs/nope')).status).toBe(404)

    const state = (await (await api('/api/state')).json()) as {
      storage: { engine: string; degraded: boolean; inspector: boolean }
    }
    expect(state.storage).toMatchObject({ engine: 'sqlite', degraded: false, inspector: true })
  })

  it('serves the snapshot, or says plainly that a legacy run has none', async () => {
    expect(await (await api('/api/runs/run_seed/snapshot')).json()).toMatchObject({
      available: true,
      snapshot: { compilerVersion: 9 },
    })
    const legacy = (await (await api('/api/runs/run_legacy/snapshot')).json()) as {
      available: boolean
      reason: string
    }
    expect(legacy.available).toBe(false)
    expect(legacy.reason).toContain('predates')
  })

  it('keeps every attempt apart from the current one', async () => {
    const { attempts, current } = (await (await api('/api/runs/run_seed/attempts')).json()) as {
      attempts: { id: string; stage: { output: string } }[]
      current: { output: string }[]
    }
    expect(attempts.map((a) => a.stage.output)).toEqual(['first try'])
    expect(current[0].output).toBe('second try')
  })

  it('serves the ledger: attempts in order, and no usage claimed when none was reported', async () => {
    const ledger = (await (await api('/api/runs/run_seed/ledger')).json()) as {
      runId: string
      usage: { reported: boolean; totalTokens: number }
      entries: { kind: string; title: string; tokens: number | null }[]
    }
    expect(ledger.runId).toBe('run_seed')
    expect(ledger.usage).toMatchObject({ reported: false, totalTokens: 0 })
    expect(ledger.entries.filter((entry) => entry.kind === 'attempt')).toHaveLength(2)
    expect(ledger.entries.every((entry) => entry.tokens === null)).toBe(true)
    expect((await api('/api/runs/run_missing/ledger')).status).toBe(404)
  })

  it('pages and filters events by cursor and returns one event with its detail', async () => {
    const first = (await (await api('/api/runs/run_seed/events?limit=4')).json()) as {
      events: { seq: number; eventId: string }[]
      nextAfter: number
      hasMore: boolean
    }
    expect(first.events).toHaveLength(4)
    expect(first.hasMore).toBe(true)
    const rest = (await (
      await api(`/api/runs/run_seed/events?limit=200&after=${first.nextAfter}`)
    ).json()) as { events: { seq: number }[] }
    expect(rest.events[0].seq).toBeGreaterThan(first.nextAfter)

    const attention = (await (await api('/api/runs/run_seed/events?attention=1')).json()) as {
      events: { summary: string; exitCode: number | null }[]
    }
    expect(attention.events.map((e) => e.summary)).toEqual(['edit denied', 'bash completed'])

    const one = (await (await api(`/api/runs/run_seed/events/${first.events[1].eventId}`)).json()) as {
      eventId: string
      attemptId: string
    }
    expect(one).toMatchObject({ eventId: first.events[1].eventId })
    expect((await api('/api/runs/run_legacy/events/' + first.events[1].eventId)).status).toBe(404)
    expect((await api('/api/runs/missing/events')).status).toBe(404)
  })

  it('lets a viewer read but not post to the plugin endpoint without a signature', async () => {
    const viewer = (await (
      await api('/api/tokens', { method: 'POST', body: JSON.stringify({ name: 'v', role: 'viewer' }) })
    ).json()) as { token: string }
    expect((await api('/api/runs/run_seed/events', { token: viewer.token })).status).toBe(200)
    expect((await postEvents('bnd_seed', { schema: 1 })).status).toBe(401)
  })
})

describe('trace ingestion endpoint', () => {
  it('acknowledges committed events, dedupes a replay and rejects a conflicting rewrite', async () => {
    const secret = await secretFor('bnd_seed')
    const producer = new FakeProducer({
      sessionId: 'ses_att_2',
      producerId: 'replay-test',
      agentId: 'executer',
    })
    const batch = producer.batch(producer.scenario().slice(0, 4))
    const first = (await (await postEvents('bnd_seed', batch, secret)).json()) as {
      receipts: { status: string }[]
    }
    expect(first.receipts.map((r) => r.status)).toEqual(['accepted', 'accepted', 'accepted', 'accepted'])
    const replay = (await (await postEvents('bnd_seed', batch, secret)).json()) as {
      receipts: { status: string }[]
    }
    expect(replay.receipts.map((r) => r.status)).toEqual(['duplicate', 'duplicate', 'duplicate', 'duplicate'])
    const altered = { ...batch, events: [{ ...batch.events[0], summary: 'rewritten' }] }
    const conflict = (await (await postEvents('bnd_seed', altered, secret)).json()) as {
      receipts: { status: string }[]
    }
    expect(conflict.receipts[0].status).toBe('conflict')
  })

  it('rejects a malformed batch with 400 and an unsigned one with 401', async () => {
    const secret = await secretFor('bnd_seed')
    const bad = await postEvents('bnd_seed', { schema: 1, producerId: 'x', events: [{ schema: 1 }] }, secret)
    expect(bad.status).toBe(400)
    expect(((await bad.json()) as { error: string }).error).toContain('Invalid batch')
    expect((await postEvents('bnd_seed', { schema: 1, producerId: 'x', events: [] })).status).toBe(401)
  })

  it('refuses events for another binding’s session, records an alert, and leaks nothing', async () => {
    const secret = await secretFor('bnd_other')
    const producer = new FakeProducer({ sessionId: 'ses_att_2', producerId: 'intruder' })
    const result = (await (
      await postEvents('bnd_other', producer.batch(producer.scenario().slice(0, 2)), secret)
    ).json()) as { receipts: { status: string; reason?: string }[] }
    expect(result.receipts.every((r) => r.status === 'rejected' && r.reason === 'cross-binding')).toBe(true)
    const audit = (await (await api('/api/audit?ruleId=TRACE-CROSS-BINDING')).json()) as {
      events: { bindingId: string }[]
      total: number
    }
    expect(audit.total).toBe(1)
    expect(audit.events[0].bindingId).toBe('bnd_other')
    const events = (await (await api('/api/runs/run_seed/events?limit=200')).json()) as {
      events: { producerId: string }[]
    }
    expect(events.events.some((e) => e.producerId === 'intruder')).toBe(false)
  })

  it('keeps manual-session events apart until a run claims them, and redacts secrets', async () => {
    const secret = await secretFor('bnd_seed')
    const producer = new FakeProducer({ sessionId: 'manual_ses', producerId: 'manual' })
    const [event] = producer.scenario()
    await postEvents(
      'bnd_seed',
      producer.batch([
        {
          ...event,
          eventId: 'manual-leak',
          summary: 'ran with TOKEN=abcdef123456',
          payload: { password: 'hunter2hunter2' },
        },
      ]),
      secret,
    )
    const unresolved = (await (await api('/api/bindings/bnd_seed/unresolved-events')).json()) as {
      events: {
        eventId: string
        summary: string
        unresolved: boolean
        runId: string | null
        payload: unknown
      }[]
    }
    const stored = unresolved.events.find((e) => e.eventId === 'manual-leak')!
    expect(stored).toMatchObject({ unresolved: true, runId: null })
    expect(JSON.stringify(stored)).not.toMatch(/abcdef123456|hunter2/)
    expect((await api('/api/bindings/missing/unresolved-events')).status).toBe(404)
  })
})

describe('capture health', () => {
  it('summarises each producer, including undeclared gaps', async () => {
    const secret = await secretFor('bnd_seed')
    const producer = new FakeProducer({ sessionId: 'ses_att_2', producerId: 'gappy' })
    const events = producer.scenario()
    await postEvents('bnd_seed', producer.batch([events[0], events[1], events[5]]), secret)
    const health = (await (await api('/api/bindings/bnd_seed/capture-health')).json()) as {
      producers: { producerId: string; received: number; unexplainedGaps: number }[]
      storage: { degraded: boolean }
    }
    expect(health.producers.find((p) => p.producerId === 'gappy')).toMatchObject({
      received: 3,
      unexplainedGaps: 1,
    })
    expect(health.storage.degraded).toBe(false)
  })
})

describe('operator controls', () => {
  const tokenFor = async (role: string) =>
    (
      (await (
        await api('/api/tokens', { method: 'POST', body: JSON.stringify({ name: role, role }) })
      ).json()) as { token: string }
    ).token
  const post = (path: string, body: unknown, token = ADMIN, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers },
      body: JSON.stringify(body),
    })

  it('puts a run that was in flight at the last shutdown on hold, instead of restarting it', async () => {
    const detail = (await (await api('/api/runs/run_flying')).json()) as { run: Run }
    expect(detail.run.status).toBe('recovery_required')
    expect(detail.run.control).toMatchObject({
      pause: 'held',
      recovery: { previousStatus: 'running', interruptedStages: ['execute'] },
    })
    const audit = (await (await api('/api/audit?ruleId=RUN-RECOVERY-REQUIRED')).json()) as { total: number }
    expect(audit.total).toBe(1)
  })

  it('requires a reason for a review and records who decided, in the permanent audit trail', async () => {
    const reviewer = await tokenFor('reviewer')
    const noReason = await post(
      '/api/runs/run_gate/review',
      { stage: 'execute', decision: 'approved' },
      reviewer,
    )
    expect(noReason.status).toBe(400)
    expect(((await noReason.json()) as { error: string }).error).toContain('reason')
    const stale = await post(
      '/api/runs/run_gate/review',
      { stage: 'execute', decision: 'rejected', note: 'Not good enough', expectedRevision: 7 },
      reviewer,
    )
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ code: 'stale_revision' })
    const ok = await post(
      '/api/runs/run_gate/review',
      {
        stage: 'execute',
        decision: 'rejected',
        note: 'Not good enough',
        expectedRevision: 0,
        requestId: 'review-gate-001',
      },
      reviewer,
    )
    expect(ok.status).toBe(200)
    const body = (await ok.json()) as {
      run: Run
      request: { actorRole: string; reason: string; status: string }
      replay: boolean
    }
    expect(body.run.status).toBe('failed')
    expect(body.request).toMatchObject({
      actorRole: 'reviewer',
      reason: 'Not good enough',
      status: 'completed',
    })
    const again = (await (
      await post(
        '/api/runs/run_gate/review',
        {
          stage: 'execute',
          decision: 'rejected',
          note: 'Not good enough',
          expectedRevision: 0,
          requestId: 'review-gate-001',
        },
        reviewer,
      )
    ).json()) as { replay: boolean }
    expect(again.replay).toBe(true)
    const audit = (await (await api('/api/audit?runId=run_gate&ruleId=CONTROL-REVIEW')).json()) as {
      events: { actorRole: string; reason: string; correlationId: string }[]
    }
    expect(audit.events[0]).toMatchObject({
      actorRole: 'reviewer',
      reason: 'Not good enough',
      correlationId: 'review-gate-001',
    })
  })

  it('enforces the role for each action and uses the Idempotency-Key header', async () => {
    const viewer = await tokenFor('viewer')
    const reviewer = await tokenFor('reviewer')
    const owner = await tokenFor('owner')
    const reason = { reason: 'Looking into the output' }
    expect((await post('/api/runs/run_gate2/pause', reason, viewer)).status).toBe(403)
    expect((await post('/api/runs/run_gate2/resume', reason, reviewer)).status).toBe(403)
    expect((await post('/api/runs/run_gate2/repair', reason, reviewer)).status).toBe(403)
    expect((await post('/api/runs/run_gate2/cancel', {}, viewer)).status).toBe(403)

    const paused = await post('/api/runs/run_gate2/pause', reason, reviewer, {
      'idempotency-key': 'pause-key-0001',
    })
    expect(paused.status).toBe(200)
    expect(((await paused.json()) as { run: Run }).run.control).toMatchObject({ pause: 'held' })
    const replay = (await (
      await post('/api/runs/run_gate2/pause', reason, reviewer, { 'idempotency-key': 'pause-key-0001' })
    ).json()) as { replay: boolean }
    expect(replay.replay).toBe(true)
    expect((await post('/api/runs/run_gate2/pause', reason, reviewer)).status).toBe(409)

    const stop = await post('/api/runs/run_gate2/cancel', { reason: 'Not needed any more' }, owner)
    expect(stop.status).toBe(200)
    expect(((await stop.json()) as { run: Run }).run.status).toBe('cancelled')
    expect((await post('/api/runs/run_gate2/cancel', {}, owner)).status).toBe(409)
    expect((await post('/api/runs/missing/pause', reason, reviewer)).status).toBe(404)
  })

  it('lets an owner explicitly resume an interrupted run, which is then run as a new attempt', async () => {
    const reviewer = await tokenFor('reviewer')
    const owner = await tokenFor('owner')
    const reason = { reason: 'Nothing is still running there' }
    expect((await post('/api/runs/run_flying/resume', reason, reviewer)).status).toBe(403)
    const resumed = await post('/api/runs/run_flying/resume', reason, owner)
    expect(resumed.status).toBe(200)
    const body = (await resumed.json()) as {
      request: { fromStatus: string; result: string; actorRole: string }
    }
    expect(body.request).toMatchObject({ fromStatus: 'recovery_required', actorRole: 'owner' })
    expect(body.request.result).toMatch(/run again as a new attempt/)
    const controls = (await (await api('/api/runs/run_flying/controls')).json()) as {
      requests: unknown[]
      revision: number
    }
    expect(controls.requests.length).toBeGreaterThan(0)
    expect(controls.revision).toBeGreaterThan(0)
  })
})

describe('test evidence API', () => {
  const tokenOf = async (role: string) =>
    (
      (await (
        await api('/api/tokens', { method: 'POST', body: JSON.stringify({ name: `ev-${role}`, role }) })
      ).json()) as { token: string }
    ).token
  const PNG = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(40, 3),
  ])
  const report = (tests: unknown[]) => ({ schema: 1, framework: 'runner', tests })
  const importReport = (runId: string, body: unknown, token = ADMIN, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/runs/${runId}/ingestions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers },
      body: JSON.stringify(body),
    })
  const upload = (runId: string, bytes: Buffer | string, type: string, query = '', token = ADMIN) =>
    fetch(`${base}/api/runs/${runId}/artifacts?name=shot.png${query}`, {
      method: 'POST',
      headers: { 'content-type': type, authorization: `Bearer ${token}` },
      body: bytes,
    })

  it('imports a report, lists tests, failures and receipts, and leaves the run’s outcome alone', async () => {
    const before = ((await (await api('/api/runs/run_seed')).json()) as { run: Run }).run.status
    const res = await importReport('run_seed', {
      format: 'generic',
      attemptId: 'att_2',
      report: report([
        { suite: 'cart', name: 'adds', status: 'passed' },
        { suite: 'cart', name: 'discount', status: 'failed', error: { message: 'expect(90).toBe(95)' } },
      ]),
    })
    expect(res.status).toBe(201)
    const outcome = (await res.json()) as {
      receipt: { outcome: string; accepted: number }
      execution: { counts: { failed: number } }
    }
    expect(outcome.receipt).toMatchObject({ outcome: 'accepted', accepted: 2 })
    expect(outcome.execution.counts.failed).toBe(1)

    const tests = (await (await api('/api/runs/run_seed/tests?failing=1')).json()) as {
      results: { name: string; attemptId: string }[]
      executions: unknown[]
    }
    expect(tests.results.map((t) => t.name)).toEqual(['discount'])
    expect(tests.results[0].attemptId).toBe('att_2')

    const failures = (await (await api('/api/runs/run_seed/failures')).json()) as {
      failures: { category: string; source: string; resolution: string }[]
      reach: Record<string, unknown>
    }
    expect(failures.failures.find((f) => f.source === 'test')).toMatchObject({
      category: 'test_assertion',
      resolution: 'open',
    })
    expect(Object.keys(failures.reach).length).toBeGreaterThan(0)

    const receipts = (await (await api('/api/runs/run_seed/ingestions')).json()) as { receipts: unknown[] }
    expect(receipts.receipts.length).toBeGreaterThan(0)
    expect(((await (await api('/api/runs/run_seed')).json()) as { run: Run }).run.status).toBe(before)
    const audit = (await (await api('/api/audit?runId=run_seed&ruleId=EVIDENCE-IMPORTED')).json()) as {
      events: { actorRole: string }[]
    }
    expect(audit.events[0].actorRole).toBe('admin')
  })

  it('replays an identical import and refuses a reused key with different content', async () => {
    const body = {
      format: 'generic',
      attemptId: 'att_2',
      report: report([{ name: 'replayed', status: 'passed' }]),
    }
    const first = await importReport('run_seed', body, ADMIN, { 'idempotency-key': 'import-key-001' })
    expect(first.status).toBe(201)
    const again = await importReport('run_seed', body, ADMIN, { 'idempotency-key': 'import-key-001' })
    expect(again.status).toBe(200)
    expect(((await again.json()) as { replay: boolean }).replay).toBe(true)
    const conflict = await importReport(
      'run_seed',
      { ...body, report: report([{ name: 'different', status: 'passed' }]) },
      ADMIN,
      { 'idempotency-key': 'import-key-001' },
    )
    expect(conflict.status).toBe(409)
  })

  it('follows a test across the runs of a repository and groups recurring failures', async () => {
    const second = await importReport('run_legacy', {
      format: 'generic',
      report: report([
        { suite: 'cart', name: 'adds', status: 'passed' },
        { suite: 'cart', name: 'discount', status: 'passed' },
      ]),
    })
    expect(second.status).toBe(201)

    const history = (await (await api('/api/bindings/bnd_seed/test-history')).json()) as TestHistory
    expect(history.available).toBe(true)
    expect(history.runsWithResults).toBeGreaterThanOrEqual(2)
    const discount = history.tests.find((test) => test.name === 'discount')!
    expect(discount.runs).toBeGreaterThanOrEqual(2)
    expect(discount.failed).toBeGreaterThanOrEqual(1)
    expect(discount.passed).toBeGreaterThanOrEqual(1)
    expect(discount.history.map((entry) => entry.runId)).toEqual(
      expect.arrayContaining(['run_seed', 'run_legacy']),
    )
    expect(history.tests.find((test) => test.name === 'adds')).toMatchObject({ verdict: 'stable', failed: 0 })
    expect(history.clusters.length).toBeGreaterThanOrEqual(1)
    expect(history.clusters[0]).toMatchObject({
      runs: expect.any(Number),
      lastRunId: expect.stringMatching(/^run_/),
    })

    // Another repository's runs reported nothing, and an unknown one does not exist.
    const other = (await (await api('/api/bindings/bnd_other/test-history')).json()) as TestHistory
    expect(other.totals.tests).toBe(0)
    expect((await api('/api/bindings/bnd_none/test-history')).status).toBe(404)
  })

  it('records a rejection as a receipt and answers 422', async () => {
    const res = await importReport('run_seed', {
      format: 'junit',
      report: '<!DOCTYPE a [<!ENTITY x "y">]><testsuite/>',
    })
    expect(res.status).toBe(422)
    const body = (await res.json()) as { error: string; receipt: { outcome: string } }
    expect(body.error).toMatch(/DOCTYPE/)
    expect(body.receipt.outcome).toBe('rejected')
    const failures = (await (await api('/api/runs/run_seed/failures')).json()) as {
      failures: { category: string }[]
    }
    expect(failures.failures.some((f) => f.category === 'evidence_ingestion')).toBe(true)
    expect((await importReport('run_seed', { format: 'nope', report: {} })).status).toBe(400)
    expect((await importReport('missing', { format: 'generic', report: report([]) })).status).toBe(404)
    expect(
      (await importReport('run_seed', { format: 'generic', attemptId: 'att_other', report: report([]) }))
        .status,
    ).toBe(400)
  })

  it('limits who can import, and gives viewers and reviewers only the reading side', async () => {
    const viewer = await tokenOf('viewer')
    const reviewer = await tokenOf('reviewer')
    const body = { format: 'generic', report: report([]) }
    expect((await importReport('run_seed', body, viewer)).status).toBe(403)
    expect((await importReport('run_seed', body, reviewer)).status).toBe(403)
    expect((await upload('run_seed', PNG, 'image/png', '', reviewer)).status).toBe(403)
    expect((await api('/api/runs/run_seed/tests', { token: viewer })).status).toBe(200)
    expect((await api('/api/runs/run_seed/failures', { token: viewer })).status).toBe(200)
  })

  it('stores an upload and serves it with defensive headers, recording the access', async () => {
    const res = await upload('run_seed', PNG, 'image/png', '&attemptId=att_2')
    expect(res.status).toBe(201)
    const artifact = (await res.json()) as {
      id: string
      mime: string
      sha256: string
      name: string
      storageKey?: string
    }
    expect(artifact).toMatchObject({ mime: 'image/png', name: 'shot.png' })
    expect(artifact.storageKey).toBeUndefined()

    const content = await api(`/api/artifacts/${artifact.id}/content`)
    expect(content.status).toBe(200)
    expect(content.headers.get('content-type')).toBe('image/png')
    expect(content.headers.get('x-content-type-options')).toBe('nosniff')
    expect(content.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(content.headers.get('content-disposition')).toMatch(/^inline;/)
    expect(Buffer.from(await content.arrayBuffer()).equals(PNG)).toBe(true)
    expect((await api(`/api/artifacts/${artifact.id}/content`, { token: null })).status).toBe(401)

    const download = await api(`/api/artifacts/${artifact.id}/content?download=1`)
    expect(download.headers.get('content-disposition')).toMatch(/^attachment;/)
    const audit = (await (await api('/api/audit?ruleId=ARTIFACT-ACCESS')).json()) as { total: number }
    expect(audit.total).toBeGreaterThan(0)
    const list = (await (await api('/api/runs/run_seed/artifacts')).json()) as {
      artifacts: { id: string; integrity: string }[]
    }
    expect(list.artifacts.find((a) => a.id === artifact.id)!.integrity).toBe('intact')
  })

  it('never renders uploaded HTML or scripts as page content', async () => {
    const res = await upload('run_seed', '<html><script>alert(1)</script></html>', 'text/html')
    expect(res.status).toBe(201)
    const { id } = (await res.json()) as { id: string }
    const content = await api(`/api/artifacts/${id}/content`)
    expect(content.headers.get('content-type')).toBe('application/octet-stream')
    expect(content.headers.get('content-disposition')).toMatch(/^attachment;/)
    expect((await upload('run_seed', '<svg onload=alert(1)/>', 'image/svg+xml')).status).toBe(415)
  })

  it('rejects a mismatched hash, a contradicting type and an unknown attempt', async () => {
    expect((await upload('run_seed', PNG, 'image/png', `&sha256=${'f'.repeat(64)}`)).status).toBe(400)
    expect((await upload('run_seed', PNG, 'image/jpeg')).status).toBe(415)
    expect((await upload('run_seed', PNG, 'image/png', '&attemptId=att_other')).status).toBe(400)
    expect((await upload('missing', PNG, 'image/png')).status).toBe(404)
  })

  it('redacts secrets in uploaded text and reports the stored hash separately', async () => {
    const res = await upload('run_seed', 'ok\nexport API_TOKEN=abcdef123456\n', 'text/plain')
    const artifact = (await res.json()) as {
      id: string
      redaction: { applied: boolean; markers: number }
      sha256: string
      originalSha256: string
    }
    expect(artifact.redaction).toMatchObject({ applied: true })
    expect(artifact.sha256).not.toBe(artifact.originalSha256)
    const text = await (await api(`/api/artifacts/${artifact.id}/content`)).text()
    expect(text).not.toContain('abcdef123456')
  })

  it('detects an artifact changed on disk and refuses to serve it', async () => {
    const { id, sha256 } = (await (
      await upload('run_seed', Buffer.concat([PNG, Buffer.from('unique-tamper-target')]), 'image/png')
    ).json()) as { id: string; sha256: string }
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(dataDir, 'artifacts', sha256.slice(0, 2), sha256.slice(2, 4), sha256), 'altered')
    const content = await api(`/api/artifacts/${id}/content`)
    expect(content.status).toBe(409)
    expect(((await content.json()) as { error: string }).error).toMatch(/no longer match/)
    const list = (await (await api('/api/runs/run_seed/artifacts')).json()) as {
      artifacts: { id: string; integrity: string }[]
    }
    expect(list.artifacts.find((a) => a.id === id)!.integrity).toBe('mismatch')
  })

  it('lets a scoped producer submit only for its own run and attempt, until revoked or expired', async () => {
    const owner = await tokenOf('owner')
    const asOwner = await fetch(`${base}/api/runs/run_seed/ingestion-credentials`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${owner}` },
      body: JSON.stringify({
        label: 'ci',
        attemptId: 'att_2',
        ttlMinutes: 30,
        reason: 'CI uploads for this run',
      }),
    })
    expect(asOwner.status).toBe(201)
    const issued = (await asOwner.json()) as { id: string; token: string }
    expect(issued.token).toMatch(/^ctp_/)

    const ok = await importReport(
      'run_seed',
      { format: 'generic', report: report([{ name: 'from ci', status: 'passed' }]) },
      issued.token,
    )
    expect(ok.status).toBe(201)
    const accepted = (await ok.json()) as {
      execution: { attemptId: string; source: string; importedBy: string }
    }
    expect(accepted.execution).toMatchObject({
      attemptId: 'att_2',
      source: 'producer',
      importedBy: 'producer ci',
    })

    expect(
      (
        await importReport(
          'run_seed',
          { format: 'generic', attemptId: 'att_1', report: report([]) },
          issued.token,
        )
      ).status,
    ).toBe(403)
    expect(
      (await importReport('run_legacy', { format: 'generic', report: report([]) }, issued.token)).status,
    ).toBe(403)
    expect((await upload('run_seed', PNG, 'image/png', '', issued.token)).status).toBe(201)
    expect((await api('/api/state', { token: issued.token })).status).toBe(403)
    expect((await api('/api/runs/run_seed/tests', { token: issued.token })).status).toBe(403)
    expect(
      (await api('/api/runs/run_seed/pause', { method: 'POST', token: issued.token, body: '{}' })).status,
    ).toBe(403)
    expect(
      (await importReport('run_seed', { format: 'generic', report: report([]) }, 'ctp_forged')).status,
    ).toBe(401)

    const viewer = await tokenOf('viewer')
    expect(
      (
        await fetch(`${base}/api/runs/run_seed/ingestion-credentials`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${viewer}` },
          body: '{}',
        })
      ).status,
    ).toBe(403)
    const revoke = await api(`/api/runs/run_seed/ingestion-credentials/${issued.id}`, { method: 'DELETE' })
    expect(revoke.status).toBe(200)
    expect(
      (await importReport('run_seed', { format: 'generic', report: report([]) }, issued.token)).status,
    ).toBe(401)
    const audit = (await (await api('/api/audit?ruleId=EVIDENCE-CREDENTIAL')).json()) as {
      events: { reason: string }[]
    }
    expect(audit.events[0].reason).toBe('CI uploads for this run')
  })

  it('ingests a JUnit report and a real Playwright report', async () => {
    const { readFile } = await import('node:fs/promises')
    const playwright = JSON.parse(
      await readFile(join(import.meta.dirname, 'ingestion', 'fixtures', 'playwright-1.63.json'), 'utf8'),
    )
    const pw = await importReport('run_seed', {
      format: 'playwright',
      attemptId: 'att_2',
      report: playwright,
    })
    expect(pw.status).toBe(201)
    const junit = await importReport('run_seed', {
      format: 'junit',
      attemptId: 'att_1',
      report: await readFile(join(import.meta.dirname, 'ingestion', 'fixtures', 'junit-basic.xml'), 'utf8'),
    })
    expect(junit.status).toBe(201)
    const tests = (await (await api('/api/runs/run_seed/tests?limit=500')).json()) as {
      results: { name: string }[]
      executions: { format: string }[]
    }
    expect(tests.executions.map((e) => e.format)).toEqual(expect.arrayContaining(['playwright', 'junit']))
    expect(tests.results.length).toBeGreaterThan(30)
    const artifacts = (await (await api('/api/runs/run_seed/artifacts')).json()) as {
      artifacts: { origin: string }[]
    }
    expect(artifacts.artifacts.some((a) => a.origin === 'inline')).toBe(true)
  })
})

describe('evidence export v2 and retention', () => {
  it('exports a verifiable record and logs the export after its own cutoff', async () => {
    const res = await api('/api/runs/run_seed/evidence?version=2')
    expect(res.status).toBe(200)
    const bundle = (await res.json()) as EvidenceBundleV2
    expect(bundle).toMatchObject({
      schema: 2,
      snapshot: { available: true },
      retention: { auditDeletion: 'never' },
    })
    expect(bundle.auditChain.ok).toBe(true)
    expect(bundle.attempts.map((a) => a.id)).toEqual(['att_1'])
    const { verifyBundleV2 } = await import('./export-v2.js')
    const check = await verifyBundleV2(bundle)
    expect(check.digest.ok && check.chain.ok).toBe(true)

    const logged = (await (await api('/api/audit?ruleId=EVIDENCE-EXPORTED&runId=run_seed')).json()) as {
      events: { seq: number; detail: string; refs: string[] }[]
    }
    expect(logged.events[0].refs).toEqual([bundle.integrity.digest])
    expect(logged.events[0].seq).toBeGreaterThan(bundle.cutoff.auditSeq!)
    expect(bundle.audit.some((e) => e.id && e.seq === logged.events[0].seq)).toBe(false)

    const download = await api('/api/runs/run_seed/evidence?version=2&download=1')
    expect(download.headers.get('content-disposition')).toContain('run_seed-evidence-v2.json')
    expect((await api('/api/runs/missing/evidence?version=2')).status).toBe(404)
    expect(((await (await api('/api/runs/run_seed/evidence')).json()) as { schema: number }).schema).toBe(1)
  })

  it('changes retention only for an administrator, with a reason, and records it', async () => {
    const owner = (
      (await (
        await api('/api/tokens', {
          method: 'POST',
          body: JSON.stringify({ name: 'ret-owner', role: 'owner' }),
        })
      ).json()) as { token: string }
    ).token
    const put = (body: unknown, token = ADMIN) =>
      api('/api/retention', { method: 'PUT', token, body: JSON.stringify(body) })
    expect(
      ((await (await api('/api/retention', { token: owner })).json()) as { auditDeletion: string })
        .auditDeletion,
    ).toBe('never')
    expect((await put({ artifactDays: 30, traceDays: null, reason: 'Keep a month' }, owner)).status).toBe(403)
    expect((await put({ artifactDays: 30, traceDays: null })).status).toBe(400)
    expect(
      (await put({ artifactDays: 0, traceDays: null, reason: 'Zero days is not a policy' })).status,
    ).toBe(400)
    const ok = await put({ artifactDays: 30, traceDays: 90, reason: 'Retention agreed with security' })
    expect(ok.status).toBe(200)
    expect(
      ((await ok.json()) as { policy: { artifactDays: number; updatedBy: string } }).policy,
    ).toMatchObject({ artifactDays: 30, updatedBy: 'admin (env) (admin)' })
    const audit = (await (await api('/api/audit?ruleId=RETENTION-POLICY')).json()) as {
      events: { reason: string; detail: string }[]
    }
    expect(audit.events[0]).toMatchObject({ reason: 'Retention agreed with security' })
    expect(audit.events[0].detail).toContain('30')
    const artifacts = (await (await api('/api/runs/run_seed/artifacts')).json()) as {
      artifacts: { retainUntil: string | null }[]
    }
    expect(artifacts.artifacts.every((a) => a.retainUntil !== null)).toBe(true)
    await put({ artifactDays: null, traceDays: null, reason: 'Back to keeping everything' })
  })
})

describe('audit queries', () => {
  it('filters server-side, pages by cursor and verifies a requested range', async () => {
    const byActor = (await (await api('/api/audit?actor=alice')).json()) as {
      events: { actor: string }[]
      total: number
    }
    expect(byActor.total).toBe(2)
    expect(byActor.events.every((e) => e.actor === 'alice')).toBe(true)
    const deny = (await (await api('/api/audit?kind=deny&runId=run_seed')).json()) as { total: number }
    expect(deny.total).toBe(2)

    const page = (await (await api('/api/audit?limit=2')).json()) as {
      events: { seq: number }[]
      nextCursor: number | null
    }
    expect(page.nextCursor).not.toBeNull()
    const older = (await (await api(`/api/audit?limit=2&cursor=${page.nextCursor}`)).json()) as {
      events: { seq: number }[]
    }
    expect(older.events[0].seq).toBeLessThan(page.events[1].seq)

    const verify = (await (await api('/api/audit/verify')).json()) as {
      ok: boolean
      head: { id: string }
      range: { fromSeq: number }
      total: number
    }
    expect(verify).toMatchObject({ ok: true })
    expect(verify.head.id).toMatch(/^evt_/)
    const slice = (await (await api(`/api/audit/verify?fromSeq=${page.events[1].seq}`)).json()) as {
      ok: boolean
      checked: number
    }
    expect(slice.ok).toBe(true)
    expect(slice.checked).toBeLessThan(verify.total)
  })
})
