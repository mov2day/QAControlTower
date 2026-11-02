// @vitest-environment node
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Binding, Run, TowerState } from '../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from './catalog.js'
import { OpenCodeDriver } from './runtime/opencode.js'
import { staticRuntimes } from './runtime/registry.js'
import { Orchestrator } from './orchestrator.js'
import { createInspector } from './inspector.js'
import { SessionLinks } from './session-links.js'
import { SqliteTowerStore } from './sqlite-store.js'
import { StorageError } from './store.js'
import { FakeRuntimeDriver } from './testing/fake-runtime.js'

const seed = (): TowerState => ({ bindings: [], runs: [], audit: [], settings: { repositoryRoots: [] } })

function pool() {
  let counter = 0
  const created: string[] = []
  const instance = {
    providers: async () => ({ providers: [] }),
    createSession: async () => {
      const id = `ses_${++counter}`
      created.push(id)
      return { id }
    },
    prompt: async () => ({ info: { id: 'm', role: 'assistant' }, parts: [{ type: 'text', text: 'done' }] }),
    abort: async () => true,
    diff: async () => [],
    messages: async () => [],
  }
  return {
    pool: staticRuntimes(
      new OpenCodeDriver({
        get: async () => instance as never,
        release: async () => undefined,
        stopAll: async () => undefined,
      }),
    ),
    created,
  }
}

const binding = (id = 'bnd_a'): Binding =>
  ({
    id,
    repositoryName: 'demo',
    repositoryPath: '/tmp/demo',
    status: 'published',
    policyVersion: 1,
    defaultModel: 'p/m',
    agents: cloneBuiltInAgents(),
    pipeline: structuredClone(DEFAULT_PIPELINE).map((gate) => ({
      ...gate,
      enabled: gate.stage === 'research',
      review: 'off' as const,
      autoReview: false,
    })),
    budgets: { maxRunMinutes: 5, maxRepairAttempts: 1, maxReviewRounds: 1 },
    reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
    revokedSkills: [],
    createdAt: '',
    updatedAt: '',
    publishedAt: null,
    revocation: null,
    lastDeployment: null,
  }) as Binding

const settle = async (store: SqliteTowerStore, runId: string) => {
  for (let i = 0; i < 300; i++) {
    const run = store.get().runs.find((entry) => entry.id === runId)
    if (run && run.status !== 'running') return run
    await new Promise((done) => setTimeout(done, 10))
  }
  throw new Error('run did not settle')
}

describe('durable control writes', () => {
  it('persists correlated runtime tool observations in the run timeline', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    const inspector = createInspector(store.database)
    const driver = new FakeRuntimeDriver({ reply: () => 'draft' })
    const prompt = driver.prompt.bind(driver)
    driver.prompt = async (path, session, request) => {
      const event = {
        tool: 'mcp',
        target: 'docs/search',
        callId: 'codex_example',
        enforcement: 'unknown' as const,
      }
      request.onToolEvent?.({ ...event, status: 'started' })
      request.onToolEvent?.({ ...event, status: 'completed' })
      return prompt(path, session, request)
    }
    const b = binding()
    await store.update((state) => void state.bindings.push(b))
    const run = await new Orchestrator(store, staticRuntimes(driver), inspector).startRun(b, 'task')
    await settle(store, run.id)
    const events = inspector.trace.forRun(run.id, { tool: 'mcp' }).events
    expect(events.map((event) => [event.callId, event.status, event.payload?.enforcement])).toEqual([
      ['codex_example', 'started', 'unknown'],
      ['codex_example', 'completed', 'unknown'],
    ])
    expect(inspector.trace.coverage(run.id).incompleteCalls).toEqual([])
    store.close()
  })

  it('does not accept or dispatch a run whose acceptance cannot be stored', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    const { pool: fake, created } = pool()
    const orchestrator = new Orchestrator(store, fake, createInspector(store.database))
    const b = binding()
    await store.update((state) => void state.bindings.push(b))
    store.database.exec(
      "CREATE TRIGGER no_runs BEFORE INSERT ON runs BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    )

    await expect(orchestrator.startRun(b, 'task')).rejects.toBeInstanceOf(StorageError)
    await new Promise((done) => setTimeout(done, 50))
    expect(created).toEqual([])
    expect(store.get().runs).toEqual([])
    expect(store.auditTotal()).toBe(0)
    store.close()
  })

  it('does not dispatch a stage whose start cannot be recorded', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    const { pool: fake, created } = pool()
    const orchestrator = new Orchestrator(store, fake, createInspector(store.database))
    const b = binding()
    await store.update((state) => void state.bindings.push(b))
    store.database.exec(
      "CREATE TRIGGER no_updates BEFORE UPDATE ON runs BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    )
    const run = await orchestrator.startRun(b, 'task')
    const done = await settle(store, run.id)
    expect(created).toEqual([])
    expect(done.status).toBe('failed')
    expect(done.stages[0].error).toContain('could not be saved')
    store.close()
  })

  it('refuses an approval it cannot store and leaves the stage awaiting review', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    const { pool: fake } = pool()
    const orchestrator = new Orchestrator(store, fake, createInspector(store.database))
    const b = binding()
    b.pipeline[0].review = 'blocking'
    await store.update((state) => void state.bindings.push(b))
    const run = await orchestrator.startRun(b, 'task')
    await settle(store, run.id).catch(() => undefined)
    for (let i = 0; i < 300 && store.get().runs[0].status !== 'awaiting_review'; i++)
      await new Promise((done) => setTimeout(done, 10))
    store.database.exec(
      "CREATE TRIGGER no_updates BEFORE UPDATE ON runs BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    )
    await expect(orchestrator.review(run.id, 'research', 'approved', 'ok', 'alice')).rejects.toBeInstanceOf(
      StorageError,
    )
    const after = store.get().runs[0] as Run
    expect(after.status).toBe('awaiting_review')
    expect(after.stages[0].review).toBeNull()
    store.close()
  })
})

describe('persisted session links', () => {
  it('survives a restart and is never disclosed to another binding', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ct-links-'))
    const file = join(dir, 'tower.db')
    const first = new SqliteTowerStore(file, seed)
    await first.load()
    const { pool: fake } = pool()
    const b = binding()
    await first.update((state) => void state.bindings.push(b))
    const run = await new Orchestrator(first, fake, createInspector(first.database)).startRun(b, 'task')
    await settle(first, run.id)
    const attemptId = first.get().runs[0].stages[0].attemptId
    expect(attemptId).toMatch(/^att_/)
    first.close()

    const second = new SqliteTowerStore(file, seed)
    await second.load()
    const orchestrator = new Orchestrator(second, fake, createInspector(second.database))
    expect(orchestrator.ownerOf('ses_1', 'bnd_a')).toMatchObject({
      runId: run.id,
      stage: 'research',
      bindingId: 'bnd_a',
      attemptId,
    })
    expect(orchestrator.ownerOf('ses_1', 'bnd_other')).toBeNull()
    expect(orchestrator.ownerOf('ses_unknown', 'bnd_a')).toBeNull()
    second.close()
  })

  it('refuses to re-point a session at another binding', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    const links = new SessionLinks(store.database)
    const base = {
      runId: null,
      attemptId: null,
      stage: null,
      agentId: null,
      parentSessionId: null,
      source: 'plugin' as const,
    }
    links.link({ ...base, sessionId: 's1', bindingId: 'a' })
    expect(() => links.link({ ...base, sessionId: 's1', bindingId: 'b' })).toThrow(/another binding/)
    links.link({ ...base, sessionId: 's1', bindingId: 'a', runId: 'run_1' })
    expect(links.get('s1')?.runId).toBe('run_1')
    store.close()
  })
})

describe('lifecycle trace', () => {
  it('records a Tower-driven Claude Code stage’s denials and exit codes, which no plugin reports', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    const inspector = createInspector(store.database)
    const driver = new FakeRuntimeDriver({
      denied: () => [
        {
          tool: 'edit',
          target: 'src/cart.js',
          detail: "Control Tower denied edit on 'src/cart.js' (rule DEFAULT-DENY): not allowed.",
        },
        { tool: 'read', target: '.env', detail: 'Claude Code refused Read under its permission rules.' },
        {
          tool: 'shell',
          target: 'rm -rf x',
          detail: "DEFAULT-DENY: Command is not on the agent's allowlist.",
        },
      ],
      commands: () => [{ command: 'node test.js', exit: 3, output: 'add is wrong' }],
    })
    const b = { ...binding(), runtime: 'claude-code' } as Binding
    await store.update((state) => void state.bindings.push(b))
    const run = await new Orchestrator(store, staticRuntimes(driver, 'claude-code'), inspector).startRun(
      b,
      'task',
    )
    const settled = await settle(store, run.id)

    expect(settled.stages[0].denials.map((denial) => denial.ruleId)).toEqual([
      'DEFAULT-DENY',
      'CLAUDE-CODE-PERMISSION',
      'DEFAULT-DENY',
    ])
    const events = inspector.trace.forRun(run.id, {}, 0, 200).events
    expect(
      events.filter((event) => event.category === 'policy').map((event) => `${event.target}:${event.ruleId}`),
    ).toEqual(['src/cart.js:DEFAULT-DENY', '.env:CLAUDE-CODE-PERMISSION', 'rm -rf x:DEFAULT-DENY'])
    const command = events.find((event) => event.category === 'command')!
    expect(command).toMatchObject({
      status: 'failed',
      exitCode: 3,
      target: 'node test.js',
      attemptId: expect.stringMatching(/^att_/),
    })
    store.close()
  })

  it('records run, attempt, session and completion events with causal ids, once each', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    const inspector = createInspector(store.database)
    const { pool: fake } = pool()
    const b = binding()
    await store.update((state) => void state.bindings.push(b))
    const run = await new Orchestrator(store, fake, inspector).startRun(b, 'task', 'alice (owner)')
    await settle(store, run.id)

    const events = inspector.trace.forRun(run.id, {}, 0, 200).events
    expect(events.map((e) => `${e.category}:${e.status}`)).toEqual([
      'run:started',
      'run:info',
      'stage:started',
      'session:started',
      'stage:completed',
      'run:completed',
    ])
    expect(inspector.trace.unresolvedFor(b.id)).toEqual([])
    expect(events[2].attemptId).toMatch(/^att_/)
    expect(events[4].attemptId).toBe(events[2].attemptId)
    expect(events.every((e) => e.source === 'tower' && e.bindingId === 'bnd_a')).toBe(true)
    expect(events[3].sessionId).toBe('ses_1')
    store.close()
  })

  it('does not record events for a write that was refused', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    const inspector = createInspector(store.database)
    const { pool: fake } = pool()
    const b = binding()
    await store.update((state) => void state.bindings.push(b))
    store.database.exec(
      "CREATE TRIGGER no_runs BEFORE INSERT ON runs BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    )
    await expect(new Orchestrator(store, fake, inspector).startRun(b, 'task')).rejects.toBeInstanceOf(
      StorageError,
    )
    expect(Number(store.database.prepare('SELECT COUNT(*) AS n FROM trace_events').get()?.n)).toBe(0)
    store.close()
  })

  it('attributes events a plugin sent before the session was linked', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    const inspector = createInspector(store.database)
    const { FakeProducer } = await import('./testing/fake-producer.js')
    const early = new FakeProducer({ sessionId: 'ses_1' })
    inspector.trace.ingest('bnd_a', early.batch(early.scenario().slice(0, 3)))
    expect(inspector.trace.unresolvedFor('bnd_a')).toHaveLength(3)

    const { pool: fake } = pool()
    const b = binding()
    await store.update((state) => void state.bindings.push(b))
    const run = await new Orchestrator(store, fake, inspector).startRun(b, 'task')
    await settle(store, run.id)
    expect(inspector.trace.unresolvedFor('bnd_a')).toEqual([])
    expect(
      inspector.trace.forRun(run.id, { sessionId: 'ses_1', category: 'tool' }).events.length,
    ).toBeGreaterThan(0)
    store.close()
  })
})
