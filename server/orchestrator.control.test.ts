import { configSnapshot } from './org-policy.js'
// @vitest-environment node
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Binding, Run, TowerState } from '../src/types.js'
import { verifyAuditChain } from './audit.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from './catalog.js'
import { OpenCodeDriver } from './runtime/opencode.js'
import { staticRuntimes, type Runtimes } from './runtime/registry.js'
import { Orchestrator } from './orchestrator.js'
import { ControlError } from './run-control.js'
import { Store, type StorageHealth } from './store.js'

class TestStore extends Store<TowerState> {
  degraded = false
  override health(): StorageHealth {
    return {
      durable: true,
      degraded: this.degraded,
      lastError: this.degraded ? 'disk full' : null,
      lastErrorAt: null,
    }
  }
}

interface Pool {
  pool: Runtimes
  prompts: string[]
  aborts: string[]
  /** Makes the next prompt for this agent wait until the returned function is called. */
  hold(agent: string): () => void
  abortResult: boolean
  commands: (agent: string, call: number) => { command: string; exit: number }[]
}

function makePool(): Pool {
  const holds = new Map<string, Promise<void>>()
  const sessions = new Map<string, { agent: string; call: number }>()
  const calls = new Map<string, number>()
  const state: Pool = {
    pool: undefined as unknown as Runtimes,
    prompts: [],
    aborts: [],
    abortResult: true,
    commands: () => [],
    hold(agent) {
      let release!: () => void
      holds.set(agent, new Promise<void>((resolve) => (release = resolve)))
      return release
    },
  }
  let counter = 0
  const instance = {
    providers: async () => ({ providers: [] }),
    createSession: async () => ({ id: `ses_${++counter}` }),
    prompt: async (sessionId: string, agent: string) => {
      const call = (calls.get(agent) ?? 0) + 1
      calls.set(agent, call)
      sessions.set(sessionId, { agent, call })
      state.prompts.push(agent)
      const gate = holds.get(agent)
      if (gate) {
        holds.delete(agent)
        await gate
      }
      return {
        info: { id: 'm', role: 'assistant' },
        parts: [{ type: 'text', text: `${agent} output ${call}` }],
      }
    },
    abort: async (sessionId: string) => {
      state.aborts.push(sessionId)
      return state.abortResult
    },
    diff: async () => [],
    messages: async (sessionId: string) => {
      const owner = sessions.get(sessionId)
      const commands = owner ? state.commands(owner.agent, owner.call) : []
      return [
        {
          info: { id: 'm', role: 'assistant' },
          parts: commands.map((c) => ({
            type: 'tool',
            tool: 'bash',
            state: {
              status: 'completed',
              input: { command: c.command },
              metadata: { exit: c.exit, output: '' },
            },
          })),
        },
      ]
    },
  }
  state.pool = staticRuntimes(
    new OpenCodeDriver({
      get: async () => instance as never,
      release: async () => undefined,
      stopAll: async () => undefined,
    }),
  )
  return state
}

const newBinding = (stages: string[], overrides: Partial<Binding> = {}): Binding =>
  ({
    id: 'bnd_test',
    repositoryName: 'demo',
    repositoryPath: '/tmp/demo',
    status: 'published',
    policyVersion: 1,
    defaultModel: 'prov/model',
    agents: cloneBuiltInAgents(),
    pipeline: structuredClone(DEFAULT_PIPELINE).map((gate) => ({
      ...gate,
      enabled: stages.includes(gate.stage),
      review: 'off' as const,
      autoReview: false,
    })),
    budgets: { maxRunMinutes: 5, maxRepairAttempts: 2, maxReviewRounds: 1 },
    reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
    revokedSkills: [],
    createdAt: '',
    updatedAt: '',
    publishedAt: null,
    revocation: null,
    lastDeployment: null,
    ...overrides,
  }) as Binding

let store: TestStore
let fake: Pool

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ct-control-'))
  store = new TestStore(join(dir, 'tower.json'), () => ({
    bindings: [],
    runs: [],
    audit: [],
    settings: { repositoryRoots: [] },
  }))
  await store.load()
  fake = makePool()
})

const seed = async (binding: Binding) => {
  await store.update((state) => void state.bindings.push(binding))
  return binding
}
const get = (runId: string): Run => store.get().runs.find((run) => run.id === runId)!
const until = async (runId: string, done: (run: Run) => boolean) => {
  for (let i = 0; i < 500; i++) {
    if (done(get(runId))) return get(runId)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`run did not reach the expected state: ${get(runId).status}`)
}
const settled = (runId: string) => until(runId, (run) => !['running', 'pause_requested'].includes(run.status))

describe('pause and resume', () => {
  it('lets the running stage finish, starts nothing after it, and resumes from the boundary', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = await seed(newBinding(['research', 'plan']))
    const release = fake.hold('research')
    const run = await orchestrator.startRun(binding, 'task', 'alice (owner)')
    await until(run.id, () => fake.prompts.length === 1)

    const paused = await orchestrator.pause(run.id, 'Checking the first output', 'bob (reviewer)', {
      actorId: 'tok_b',
      actorRole: 'reviewer',
    })
    expect(paused.run.status).toBe('pause_requested')
    expect(paused.request).toMatchObject({
      status: 'acknowledged',
      actor: 'bob (reviewer)',
      actorId: 'tok_b',
      actorRole: 'reviewer',
      reason: 'Checking the first output',
      fromStatus: 'running',
    })
    expect(paused.request.result).toMatch(/already running will finish/)

    release()
    const held = await until(run.id, (r) => r.status === 'paused')
    expect(fake.prompts).toEqual(['research'])
    expect(held.stages.map((s) => s.status)).toEqual(['passed', 'pending'])
    expect(held.control).toMatchObject({ pause: 'held' })
    expect(held.control!.requests[0]).toMatchObject({ status: 'completed', toStatus: 'paused' })
    expect(held.control!.requests[0].result).toBe('Paused before Plan.')

    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(fake.prompts).toEqual(['research'])

    await orchestrator.resume(run.id, 'Output looks fine', 'alice (owner)', {
      expectedRevision: held.control!.revision,
    })
    const done = await settled(run.id)
    expect(done.status).toBe('passed')
    expect(fake.prompts).toEqual(['research', 'planner'])
    expect(done.control!.pause).toBe('none')
  })

  it('keeps a review gate when pause arrives first, and approving it does not resume the run', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = newBinding(['research', 'plan'])
    binding.pipeline[0].review = 'blocking'
    await seed(binding)
    const run = await orchestrator.startRun(binding, 'task')
    await until(run.id, (r) => r.status === 'awaiting_review')

    const hold = await orchestrator.pause(run.id, 'Hold everything for now')
    expect(hold.run.status).toBe('awaiting_review')
    expect(hold.run.control!.pause).toBe('held')

    const approved = await orchestrator.review(
      run.id,
      'research',
      'approved',
      'Looks right',
      'carol (reviewer)',
    )
    expect(approved.run.status).toBe('paused')
    expect(approved.request.result).toMatch(/stays paused/)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(fake.prompts).toEqual(['research'])

    await orchestrator.resume(run.id, 'Ready to go on', 'alice (owner)')
    expect((await settled(run.id)).status).toBe('passed')
    expect(fake.prompts).toEqual(['research', 'planner'])
  })

  it('moves a pause request that meets a review gate into a retained hold', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = newBinding(['research', 'plan'])
    binding.pipeline[0].review = 'blocking'
    await seed(binding)
    const release = fake.hold('research')
    const run = await orchestrator.startRun(binding, 'task')
    await until(run.id, () => fake.prompts.length === 1)
    await orchestrator.pause(run.id, 'Pause before the gate')
    release()
    const gated = await until(run.id, (r) => r.status === 'awaiting_review')
    expect(gated.control!.pause).toBe('held')
    expect(gated.control!.requests[0].status).toBe('completed')
    expect(gated.control!.requests[0].result).toMatch(/review gate was reached first/)
  })

  it('refuses to resume a run that is not paused, or whose policy was republished', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = await seed(newBinding(['research', 'plan']))
    const release = fake.hold('research')
    const run = await orchestrator.startRun(binding, 'task')
    await until(run.id, () => fake.prompts.length === 1)
    await expect(orchestrator.resume(run.id, 'Not paused at all')).rejects.toThrow(/nothing to resume/)
    await orchestrator.pause(run.id, 'Pausing the run')
    release()
    await until(run.id, (r) => r.status === 'paused')

    await store.update((state) => void (state.bindings[0].policyVersion = 2))
    await expect(orchestrator.resume(run.id, 'Try to continue')).rejects.toMatchObject({
      code: 'policy_changed',
    })
    expect(get(run.id).status).toBe('paused')
    await store.update((state) => void (state.bindings[0].policyVersion = 1))
    await store.update(
      (state) => void (state.settings.emergencyDeny = { reason: 'incident', at: 'now', by: 'admin' }),
    )
    await expect(orchestrator.resume(run.id, 'Try to continue')).rejects.toMatchObject({
      code: 'emergency_deny',
    })
  })

  it('stops at the next boundary, and requires a new run, when the policy is republished mid-run', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = await seed(newBinding(['research', 'plan']))
    const release = fake.hold('research')
    const run = await orchestrator.startRun(binding, 'task')
    await until(run.id, () => fake.prompts.length === 1)
    await store.update((state) => void (state.bindings[0].policyVersion = 2))
    release()
    const done = await settled(run.id)
    expect(done.status).toBe('cancelled')
    expect(fake.prompts).toEqual(['research'])
    expect(store.get().audit[0].detail).toMatch(/republished \(v1 to v2\).*Start a new run/)
    expect(done.snapshot?.policyVersion).toBe(1)
  })

  it('holds automatically while storage is degraded and will not resume until it recovers', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = await seed(newBinding(['research', 'plan']))
    const release = fake.hold('research')
    const run = await orchestrator.startRun(binding, 'task')
    await until(run.id, () => fake.prompts.length === 1)
    store.degraded = true
    release()
    const held = await until(run.id, (r) => r.status === 'paused')
    expect(held.control!.requests.at(-1)).toMatchObject({ actor: 'system', reason: 'Storage degraded' })
    expect(fake.prompts).toEqual(['research'])
    await expect(orchestrator.resume(run.id, 'Try again please')).rejects.toMatchObject({
      code: 'storage_degraded',
    })
    store.degraded = false
    await orchestrator.resume(run.id, 'Storage is healthy again')
    expect((await settled(run.id)).status).toBe('passed')
  })
})

describe('concurrency, idempotency and refusals', () => {
  it('lets only one of two competing requests based on the same revision succeed', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = newBinding(['research', 'plan'])
    binding.pipeline[0].review = 'blocking'
    await seed(binding)
    const run = await orchestrator.startRun(binding, 'task')
    const waiting = await until(run.id, (r) => r.status === 'awaiting_review')
    const revision = waiting.control!.revision

    const results = await Promise.allSettled([
      orchestrator.review(run.id, 'research', 'approved', 'Approve it', 'a (reviewer)', {
        expectedRevision: revision,
      }),
      orchestrator.review(run.id, 'research', 'rejected', 'Reject it', 'b (reviewer)', {
        expectedRevision: revision,
      }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(refused.reason).toBeInstanceOf(ControlError)
    expect(['stale_revision', 'not_awaiting_review']).toContain(refused.reason.code)
    expect(get(run.id).stages[0].review).not.toBeNull()
  })

  it('treats a retried request as the same one and never starts a second stage', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = newBinding(['research', 'plan'])
    binding.pipeline[0].review = 'blocking'
    await seed(binding)
    const run = await orchestrator.startRun(binding, 'task')
    await until(run.id, (r) => r.status === 'awaiting_review')
    const options = { requestId: 'req-approve-1' }
    const first = await orchestrator.review(
      run.id,
      'research',
      'approved',
      'Approved once',
      'a (reviewer)',
      options,
    )
    const retry = await orchestrator.review(
      run.id,
      'research',
      'approved',
      'Approved once',
      'a (reviewer)',
      options,
    )
    expect(first.replay).toBe(false)
    expect(retry.replay).toBe(true)
    expect(retry.request.requestId).toBe('req-approve-1')
    await expect(
      orchestrator.review(run.id, 'research', 'rejected', 'Different', 'a (reviewer)', options),
    ).rejects.toMatchObject({ code: 'request_id_reused' })
    await settled(run.id)
    expect(fake.prompts).toEqual(['research', 'planner'])
    expect(get(run.id).control!.requests.filter((r) => r.action === 'review')).toHaveLength(1)
  })

  it('refuses a decision about an attempt that has since been replaced', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = newBinding(['research'])
    binding.pipeline[0].review = 'blocking'
    await seed(binding)
    const run = await orchestrator.startRun(binding, 'task')
    await until(run.id, (r) => r.status === 'awaiting_review')
    await expect(
      orchestrator.review(run.id, 'research', 'approved', 'About an old attempt', 'a (reviewer)', {
        attemptId: 'att_old',
      }),
    ).rejects.toMatchObject({ code: 'stale_attempt' })
    expect(get(run.id).status).toBe('awaiting_review')
  })

  it('will not approve a run that revocation or an emergency deny already blocked', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = newBinding(['research', 'plan'])
    binding.pipeline[0].review = 'blocking'
    await seed(binding)
    const run = await orchestrator.startRun(binding, 'task')
    await until(run.id, (r) => r.status === 'awaiting_review')
    await store.update(
      (state) => void (state.settings.emergencyDeny = { reason: 'incident', at: 'now', by: 'admin' }),
    )
    await expect(
      orchestrator.review(run.id, 'research', 'approved', 'Go on', 'a (reviewer)'),
    ).rejects.toMatchObject({ code: 'blocked' })
    await orchestrator.review(run.id, 'research', 'rejected', 'Ending it', 'a (reviewer)')
    expect(get(run.id).status).toBe('failed')
  })

  it('audits who did what and why, with identity fields that the hash chain covers', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = await seed(newBinding(['research', 'plan']))
    const release = fake.hold('research')
    const run = await orchestrator.startRun(binding, 'task')
    await until(run.id, () => fake.prompts.length === 1)
    await orchestrator.pause(run.id, 'Because I said so', 'bob (reviewer)', {
      actorId: 'tok_b',
      actorRole: 'reviewer',
      requestId: 'req-p',
    })
    release()
    await until(run.id, (r) => r.status === 'paused')
    const event = store.get().audit.find((e) => e.ruleId === 'CONTROL-PAUSE')!
    expect(event).toMatchObject({
      v: 2,
      actor: 'bob (reviewer)',
      actorId: 'tok_b',
      actorRole: 'reviewer',
      reason: 'Because I said so',
      correlationId: 'req-p',
      runId: run.id,
    })
    expect(verifyAuditChain(store.get().audit).ok).toBe(true)

    await expect(orchestrator.pause(run.id, 'Pause again please')).rejects.toThrow(/already/)
    expect(store.get().audit[0]).toMatchObject({ title: 'Run pause refused', ruleId: 'CONTROL-REFUSED' })
  })

  it('reports an unknown run as not found', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    await expect(orchestrator.pause('run_nope', 'No such run')).rejects.toMatchObject({ status: 404 })
  })
})

describe('stop', () => {
  it('records the intent first, then the runtime outcome, and says when the runtime did not confirm', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = await seed(newBinding(['research', 'plan']))
    const release = fake.hold('research')
    const run = await orchestrator.startRun(binding, 'task')
    await until(run.id, () => fake.prompts.length === 1)
    fake.abortResult = false

    const outcome = await orchestrator.stop(run.id, 'Wrong task entirely', 'carol (reviewer)', {
      actorId: 'tok_c',
      actorRole: 'reviewer',
    })
    release()
    expect(outcome.run.status).toBe('cancelled')
    expect(outcome.run.control!.requests[0]).toMatchObject({
      action: 'stop',
      status: 'completed',
      reason: 'Wrong task entirely',
      runtime: { acknowledged: false, unconfirmedSessions: ['ses_1'] },
    })
    expect(outcome.run.control!.requests[0].result).toMatch(/did not confirm 1 session/)
    expect(fake.aborts).toEqual(['ses_1'])
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(fake.prompts).toEqual(['research'])
  })

  it('shows "cancelling" while the runtime is being asked, and stops a paused run', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = await seed(newBinding(['research', 'plan']))
    const release = fake.hold('research')
    const run = await orchestrator.startRun(binding, 'task')
    await until(run.id, () => fake.prompts.length === 1)
    await orchestrator.pause(run.id, 'Pausing before stop')
    release()
    await until(run.id, (r) => r.status === 'paused')
    const stopped = await orchestrator.stop(run.id, 'Not needed any more', 'a (owner)')
    expect(stopped.run.status).toBe('cancelled')
    expect(stopped.request.runtime).toMatchObject({ acknowledged: null })
    await expect(orchestrator.stop(run.id, 'Stop it again')).rejects.toMatchObject({
      code: 'already_finished',
    })
  })

  it('is what revocation and an emergency deny use, and reaches paused and pause-requested runs', async () => {
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = await seed(newBinding(['research', 'plan']))
    const release = fake.hold('research')
    const first = await orchestrator.startRun(binding, 'one')
    await until(first.id, () => fake.prompts.length === 1)
    await orchestrator.pause(first.id, 'Pause the first run')
    await orchestrator.cancel(first.id, 'Emergency deny: incident', 'admin (admin)')
    release()
    const done = await until(first.id, (r) => r.status === 'cancelled')
    expect(done.control!.requests.map((r) => r.action)).toEqual(['pause', 'stop'])
    expect(store.get().audit.find((e) => e.title === 'Run cancelled')?.detail).toContain('Emergency deny')
    await orchestrator.cancel(first.id, 'again')
  })
})

describe('repair authorization', () => {
  const failing = () => {
    fake.commands = (agent, call) =>
      agent === 'executer' ? [{ command: 'npm test', exit: call === 1 ? 1 : 0 }] : []
  }
  const humanRepair = () =>
    newBinding(['implement', 'execute'], {
      governance: { requireInstructionApproval: false, repairAuthorization: 'human' },
    })

  it('stops at the failure until a person authorizes another attempt, and preserves the failed one', async () => {
    failing()
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = await seed(humanRepair())
    const run = await orchestrator.startRun(binding, 'task')
    const waiting = await until(run.id, (r) => r.status === 'awaiting_review')
    expect(waiting.escalation).toMatchObject({ reason: 'repair_authorization', stage: 'execute' })
    expect(waiting.repairs).toHaveLength(0)
    expect(fake.prompts).toEqual(['implementer', 'executer'])

    await expect(
      orchestrator.review(run.id, 'execute', 'approved', 'Just continue', 'a (reviewer)'),
    ).rejects.toMatchObject({ code: 'use_repair' })

    const outcome = await orchestrator.authorizeRepair(
      run.id,
      'Flaky selector, worth another try',
      'dana (owner)',
      { actorId: 'tok_d', actorRole: 'owner' },
    )
    expect(outcome.request.result).toMatch(/Repair attempt 1 of 2 authorized/)
    const done = await settled(run.id)
    expect(done.status).toBe('passed')
    expect(done.repairs).toHaveLength(1)
    expect(done.attempts!.find((a) => a.stage.stage === 'execute')!.stage.commands[0]).toMatchObject({
      command: 'npm test',
      exit: 1,
    })
    expect(fake.prompts).toEqual(['implementer', 'executer', 'implementer', 'executer'])
    expect(store.get().audit.some((e) => e.detail.includes('Authorized by dana (owner)'))).toBe(true)
  })

  it('judges the repair budget by the published settings, not by a saved draft edit', async () => {
    failing()
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = await seed(humanRepair())
    const run = await orchestrator.startRun(binding, 'task')
    await until(run.id, (r) => r.status === 'awaiting_review')
    await store.update((state) => {
      const target = state.bindings.find((entry) => entry.id === binding.id)!
      const published = structuredClone(configSnapshot(target))
      published.budgets.maxRepairAttempts = 0
      target.lastDeployment = { config: published } as never
      target.budgets.maxRepairAttempts = 5 // a saved, unpublished edit
    })
    await expect(
      orchestrator.authorizeRepair(run.id, 'Try again', 'dana (owner)'),
    ).rejects.toMatchObject({ code: 'budget_spent' })
  })

  it('refuses authorization when no repair is pending or the budget is spent, and rejecting ends the run', async () => {
    fake.commands = (agent) => (agent === 'executer' ? [{ command: 'npm test', exit: 1 }] : [])
    const orchestrator = new Orchestrator(store, fake.pool)
    const binding = newBinding(['implement', 'execute'], {
      governance: { requireInstructionApproval: false, repairAuthorization: 'human' },
    })
    binding.budgets.maxRepairAttempts = 1
    await seed(binding)
    const run = await orchestrator.startRun(binding, 'task')
    await until(run.id, (r) => r.status === 'awaiting_review')
    await orchestrator.authorizeRepair(run.id, 'First retry is fine', 'dana (owner)')
    const spent = await until(run.id, (r) => r.status === 'awaiting_review' && r.repairs.length === 1)
    expect(spent.escalation?.reason).toBe('repair_budget_exhausted')
    await expect(
      orchestrator.authorizeRepair(run.id, 'One more please', 'dana (owner)'),
    ).rejects.toMatchObject({ code: 'not_awaiting_repair' })
    await orchestrator.review(run.id, 'execute', 'rejected', 'Giving up here', 'dana (owner)')
    expect(get(run.id).status).toBe('failed')
  })
})

describe('restart recovery', () => {
  it('holds an interrupted run, replays nothing on its own, and replays only on explicit resume', async () => {
    const binding = await seed(newBinding(['research', 'plan']))
    const interrupted = {
      id: 'run_old',
      bindingId: binding.id,
      repositoryPath: binding.repositoryPath,
      repositoryName: 'demo',
      policyVersion: 1,
      task: 'was running',
      status: 'running',
      stages: [
        {
          stage: 'research',
          agentId: 'research',
          status: 'passed',
          sessionId: 'ses_a',
          attemptId: 'att_a',
          startedAt: null,
          endedAt: null,
          output: 'done',
          diff: '',
          denials: [],
          commands: [],
          flags: [],
          autoReviews: [],
          review: null,
          error: null,
        },
        {
          stage: 'plan',
          agentId: 'planner',
          status: 'running',
          sessionId: 'ses_b',
          attemptId: 'att_b',
          startedAt: null,
          endedAt: null,
          output: '',
          diff: '',
          denials: [],
          commands: [],
          flags: [],
          autoReviews: [],
          review: null,
          error: null,
        },
      ],
      repairs: [],
      escalation: null,
      startedAt: '2026-01-01T00:00:00Z',
      endedAt: null,
    } as unknown as Run
    await store.update((state) => void state.runs.unshift(interrupted))

    const orchestrator = new Orchestrator(store, fake.pool)
    expect(await orchestrator.recover()).toEqual({ held: ['run_old'], stopped: [] })
    const held = get('run_old')
    expect(held.status).toBe('recovery_required')
    expect(held.control!.recovery).toMatchObject({ previousStatus: 'running', interruptedStages: ['plan'] })
    expect(store.get().audit[0]).toMatchObject({ ruleId: 'RUN-RECOVERY-REQUIRED', kind: 'alert' })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(fake.prompts).toEqual([])

    await orchestrator.resume('run_old', 'Confirmed nothing is still running', 'dana (owner)')
    const done = await settled('run_old')
    expect(done.status).toBe('passed')
    expect(fake.prompts).toEqual(['planner'])
    expect(done.attempts).toHaveLength(1)
    expect(done.attempts![0]).toMatchObject({ id: 'att_b', cause: 'initial', supersededBy: 'recovery' })
  })

  it('completes a stop that was in progress, and leaves finished and gated runs alone', async () => {
    const binding = await seed(newBinding(['research']))
    const base = {
      bindingId: binding.id,
      repositoryPath: '/r',
      repositoryName: 'demo',
      policyVersion: 1,
      task: 't',
      stages: [],
      repairs: [],
      escalation: null,
      startedAt: 'x',
      endedAt: null,
    }
    await store.update((state) => {
      state.runs.unshift(
        { ...base, id: 'run_cancelling', status: 'cancelling' } as unknown as Run,
        { ...base, id: 'run_gated', status: 'awaiting_review' } as unknown as Run,
        { ...base, id: 'run_done', status: 'passed' } as unknown as Run,
      )
    })
    const orchestrator = new Orchestrator(store, fake.pool)
    expect(await orchestrator.recover()).toEqual({ held: [], stopped: ['run_cancelling'] })
    expect(get('run_cancelling').status).toBe('cancelled')
    expect(get('run_gated').status).toBe('awaiting_review')
    expect(get('run_done').status).toBe('passed')
  })
})
