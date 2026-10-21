// @vitest-environment node
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Binding, Run, TowerState } from '../src/types.js'
import { verifyAuditChain } from './audit.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from './catalog.js'
import type { InstancePool } from './opencode-server.js'
import { Orchestrator } from './orchestrator.js'
import { Store } from './store.js'

/** Scripted stand-in for `opencode serve`: no process, no model. */
interface Script {
  /** Reply for an agent prompt; throw to simulate a provider failure. */
  reply(agent: string, prompt: string, call: number): string
  /** Shell commands the session ran, per agent, as OpenCode would record them. */
  commands?(agent: string, call: number): { command: string; exit: number }[]
  diff?(agent: string): { file: string; patch: string }[]
}

function fakePool(script: Script) {
  const calls = new Map<string, number>()
  const sessions = new Map<string, { agent: string; call: number }>()
  const prompts: { agent: string; text: string }[] = []
  let counter = 0
  const instance = {
    createSession: async () => ({ id: `ses_${++counter}` }),
    prompt: async (sessionId: string, agent: string, text: string) => {
      const call = (calls.get(agent) ?? 0) + 1
      calls.set(agent, call)
      sessions.set(sessionId, { agent, call })
      prompts.push({ agent, text })
      return {
        info: { id: 'm', role: 'assistant' },
        parts: [{ type: 'text', text: script.reply(agent, text, call) }],
      }
    },
    abort: async () => true,
    diff: async (sessionId: string) => script.diff?.(sessions.get(sessionId)?.agent ?? '') ?? [],
    messages: async (sessionId: string) => {
      const owner = sessions.get(sessionId)
      const commands = owner ? (script.commands?.(owner.agent, owner.call) ?? []) : []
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
  const pool = { get: async () => instance, release: async () => undefined } as unknown as InstancePool
  return { pool, prompts }
}

let store: Store<TowerState>

const newBinding = (stages: string[], overrides: Partial<Binding> = {}): Binding => {
  const agents = cloneBuiltInAgents()
  return {
    id: 'bnd_test',
    repositoryName: 'demo',
    repositoryPath: '/tmp/demo',
    status: 'published',
    policyVersion: 1,
    defaultModel: 'prov/model',
    agents,
    pipeline: structuredClone(DEFAULT_PIPELINE).map((gate) => ({
      ...gate,
      enabled: stages.includes(gate.stage),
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
    ...overrides,
  }
}

const seed = async (binding: Binding) => {
  await store.update((state) => {
    state.bindings.push(binding)
  })
  return binding
}

const settle = async (runId: string, until: (run: Run) => boolean = (run) => run.status !== 'running') => {
  for (let i = 0; i < 400; i++) {
    const run = store.get().runs.find((entry) => entry.id === runId)!
    if (until(run)) return run
    await new Promise((done) => setTimeout(done, 10))
  }
  throw new Error(`run ${runId} did not settle: ${store.get().runs.find((r) => r.id === runId)?.status}`)
}

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ct-orch-'))
  store = new Store<TowerState>(join(dir, 'tower.json'), () => ({
    bindings: [],
    runs: [],
    audit: [],
    settings: { repositoryRoots: [] },
  }))
  await store.load()
})

describe('Orchestrator pipeline', () => {
  it('runs enabled stages in order, feeding each stage the earlier output', async () => {
    const { pool, prompts } = fakePool({ reply: (agent) => `${agent} finished` })
    const binding = await seed(newBinding(['research', 'plan']))
    const run = await new Orchestrator(store, pool).startRun(
      binding,
      'document the cart total',
      'alice (owner)',
    )
    const done = await settle(run.id)

    expect(done.status).toBe('passed')
    expect(done.stages.map((stage) => [stage.stage, stage.status])).toEqual([
      ['research', 'passed'],
      ['plan', 'passed'],
    ])
    expect(prompts.map((p) => p.agent)).toEqual(['research', 'planner'])
    expect(prompts[1].text).toContain('research finished')
    expect(store.get().audit.find((e) => e.title === 'Run accepted')?.actor).toBe('alice (owner)')
    expect(verifyAuditChain(store.get().audit).ok).toBe(true)
  })

  it('pauses at a blocking gate and resumes after approval', async () => {
    const { pool } = fakePool({ reply: (agent) => `${agent} done` })
    const binding = newBinding(['research', 'plan'])
    binding.pipeline.find((gate) => gate.stage === 'plan')!.review = 'blocking'
    await seed(binding)
    const orchestrator = new Orchestrator(store, pool)
    const run = await orchestrator.startRun(binding, 'plan the cart test')

    const paused = await settle(run.id, (r) => r.status === 'awaiting_review')
    expect(paused.stages.find((s) => s.stage === 'plan')!.status).toBe('awaiting_review')

    await orchestrator.review(run.id, 'plan', 'approved', 'looks right', 'bob (reviewer)')
    const finished = await settle(run.id)
    expect(finished.status).toBe('passed')
    expect(store.get().audit.find((e) => e.kind === 'approval')?.actor).toBe('bob (reviewer)')
  })

  it('rejecting a gate fails the run', async () => {
    const { pool } = fakePool({ reply: () => 'plan' })
    const binding = newBinding(['plan'])
    binding.pipeline.find((gate) => gate.stage === 'plan')!.review = 'blocking'
    await seed(binding)
    const orchestrator = new Orchestrator(store, pool)
    const run = await orchestrator.startRun(binding, 'plan something here')
    await settle(run.id, (r) => r.status === 'awaiting_review')
    await orchestrator.review(run.id, 'plan', 'rejected', 'no')
    expect((await settle(run.id)).status).toBe('failed')
  })

  it('refuses to approve a stage that is not waiting', async () => {
    const { pool } = fakePool({ reply: () => 'ok' })
    const binding = await seed(newBinding(['research']))
    const orchestrator = new Orchestrator(store, pool)
    const run = await orchestrator.startRun(binding, 'research the cart')
    await settle(run.id)
    await expect(orchestrator.review(run.id, 'research', 'approved', '')).rejects.toThrow(
      /not awaiting review/,
    )
  })

  it('sends a failing Execute back to Implement once, then passes', async () => {
    const { pool, prompts } = fakePool({
      reply: (agent) => `${agent} ok`,
      commands: (agent, call) =>
        agent === 'executer' ? [{ command: 'npm test', exit: call === 1 ? 1 : 0 }] : [],
    })
    const binding = await seed(newBinding(['implement', 'execute']))
    const run = await new Orchestrator(store, pool).startRun(binding, 'make the cart test pass')
    const done = await settle(run.id)

    expect(done.status).toBe('passed')
    expect(done.repairs).toHaveLength(1)
    expect(done.repairs[0].failedCommands[0]).toMatchObject({ command: 'npm test', exit: 1 })
    expect(prompts.map((p) => p.agent)).toEqual(['implementer', 'executer', 'implementer', 'executer'])
    expect(prompts[2].text).toContain('Repair attempt 1')
  })

  it('captures a snapshot at start and keeps every superseded attempt', async () => {
    const { pool } = fakePool({
      reply: (agent, _t, call) => `${agent} output ${call}`,
      commands: (agent, call) =>
        agent === 'executer' ? [{ command: 'npm test', exit: call === 1 ? 1 : 0 }] : [],
    })
    const binding = await seed(
      newBinding(['implement', 'execute'], {
        lastDeployment: {
          compilerVersion: 4,
          deployedAt: 'then',
          instructions: [{ agentId: 'implementer', hash: 'a'.repeat(64) }],
          skills: [],
          verification: { ok: true },
        } as unknown as Binding['lastDeployment'],
      }),
    )
    const run = await new Orchestrator(store, pool).startRun(binding, 'fix it')
    const done = await settle(run.id)

    expect(done.snapshot).toMatchObject({
      schema: 1,
      policyVersion: 1,
      compilerVersion: 4,
      deployedAt: 'then',
    })
    expect(done.snapshot?.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(done.attempts?.map((a) => `${a.stage.stage}#${a.ordinal}:${a.cause}`)).toEqual([
      'implement#1:initial',
      'execute#1:initial',
    ])
    expect(done.attempts?.[0].stage.output).toBe('implementer output 1')
    expect(done.attempts?.[1].stage.commands[0]).toMatchObject({ command: 'npm test', exit: 1 })
    expect(done.attempts?.[0].previousAttemptId).toBeNull()
    expect(done.stages[0].output).toBe('implementer output 2')
  })

  it('escalates to a human when the repair budget is spent', async () => {
    const { pool } = fakePool({
      reply: () => 'ok',
      commands: (agent) => (agent === 'executer' ? [{ command: 'npm test', exit: 1 }] : []),
    })
    const binding = await seed(newBinding(['implement', 'execute']))
    const run = await new Orchestrator(store, pool).startRun(binding, 'make the cart test pass')
    const done = await settle(run.id)

    expect(done.status).toBe('awaiting_review')
    expect(done.escalation).toMatchObject({ reason: 'repair_budget_exhausted', stage: 'execute' })
    expect(done.repairs).toHaveLength(1)
  })

  it('escalates when Execute produced no evidence at all', async () => {
    const { pool } = fakePool({ reply: () => 'ok' })
    const binding = await seed(newBinding(['execute']))
    const run = await new Orchestrator(store, pool).startRun(binding, 'run the checks please')
    expect((await settle(run.id)).escalation?.reason).toBe('no_test_evidence')
  })

  it('marks the run failed when a stage cannot run', async () => {
    const { pool } = fakePool({
      reply: () => {
        throw new Error('provider unavailable')
      },
    })
    const binding = await seed(newBinding(['research']))
    const run = await new Orchestrator(store, pool).startRun(binding, 'research the cart')
    const done = await settle(run.id)
    expect(done.status).toBe('failed')
    expect(done.stages[0].error).toContain('provider unavailable')
  })

  it('cancels a run whose binding is revoked before the next stage', async () => {
    const { pool } = fakePool({ reply: () => 'ok' })
    const binding = await seed(newBinding(['research', 'plan']))
    const orchestrator = new Orchestrator(store, pool)
    const run = await orchestrator.startRun(binding, 'research then plan')
    await orchestrator.cancel(run.id, 'Binding revoked: test', 'admin (admin)')
    const done = await settle(run.id)
    expect(done.status).toBe('cancelled')
    expect(store.get().audit.find((e) => e.title === 'Run cancelled')?.actor).toBe('admin (admin)')
  })

  it('sends a stage back when the independent reviewer asks for rework, then accepts it', async () => {
    const verdict = (v: string) =>
      JSON.stringify({
        verdict: v,
        findings:
          v === 'pass' ? [] : [{ severity: 'major', claim: 'c', evidence: 'e', problem: 'missing detail' }],
        feedback: v === 'pass' ? '' : 'add detail',
      })
    const { pool, prompts } = fakePool({
      reply: (agent, _text, call) =>
        agent === 'reviewer' ? verdict(call === 1 ? 'revise' : 'pass') : `research v${call}`,
    })
    const binding = newBinding(['research'])
    binding.pipeline[0].autoReview = true
    binding.agents.find((a) => a.id === 'reviewer')!.model = 'other/model'
    await seed(binding)
    const run = await new Orchestrator(store, pool).startRun(binding, 'research the cart total')
    const done = await settle(run.id)

    expect(done.status).toBe('passed')
    expect(done.stages[0].autoReviews?.map((r) => r.verdict)).toEqual(['revise', 'pass'])
    expect(prompts.filter((p) => p.agent === 'research')[1].text).toContain('Independent review feedback')
    expect(done.attempts).toHaveLength(1)
    expect(done.attempts?.[0]).toMatchObject({ cause: 'initial', ordinal: 1 })
    expect(done.attempts?.[0].stage.output).toBe('research v1')
  })

  it('escalates when automated review is enabled but the reviewer has no model', async () => {
    const { pool } = fakePool({ reply: () => 'research' })
    const binding = newBinding(['research'])
    binding.pipeline[0].autoReview = true
    await seed(binding)
    const run = await new Orchestrator(store, pool).startRun(binding, 'research the cart total')
    expect((await settle(run.id)).escalation?.reason).toBe('review_failed')
  })
})
