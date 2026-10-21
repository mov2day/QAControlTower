// @vitest-environment node
import { createHmac } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Binding, Run, StageRun, TowerState } from '../src/types.js'
import { appendAudit } from './audit.js'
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
    expect((await api('/api/bindings/missing/unresolved-events')).status).toBe(400)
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
