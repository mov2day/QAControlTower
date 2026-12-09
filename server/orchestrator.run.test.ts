// @vitest-environment node
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Binding, Run, TowerState } from '../src/types.js'
import { verifyAuditChain } from './audit.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from './catalog.js'
import { OpenCodeDriver } from './runtime/opencode.js'
import { staticRuntimes } from './runtime/registry.js'
import { Orchestrator, resolveRunScope } from './orchestrator.js'
import { summarizeRunUsage } from './usage.js'
import { RepoMemory } from './repo-memory.js'
import { SqliteTowerStore } from './sqlite-store.js'
import { Store } from './store.js'

/** Scripted stand-in for `opencode serve`: no process, no model. */
interface Script {
  /** Reply for an agent prompt; throw to simulate a provider failure. */
  reply(agent: string, prompt: string, call: number): string
  /** Shell commands the session ran, per agent, as OpenCode would record them. */
  commands?(agent: string, call: number): { command: string; exit: number }[]
  diff?(agent: string): { file: string; patch: string }[]
  /** Input tokens the runtime reports for a session of this agent. */
  tokens?(agent: string, call: number): number
}

function fakePool(script: Script) {
  const calls = new Map<string, number>()
  const sessions = new Map<string, { agent: string; call: number }>()
  const prompts: { agent: string; text: string }[] = []
  let counter = 0
  const instance = {
    providers: async () => ({ providers: [] }),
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
      const tokens = owner ? (script.tokens?.(owner.agent, owner.call) ?? 0) : 0
      return [
        {
          info: {
            id: 'm',
            role: 'assistant',
            ...(tokens > 0 ? { tokens: { input: tokens, output: 0, reasoning: 0 }, cost: tokens / 1e6 } : {}),
          },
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
  const pool = staticRuntimes(
    new OpenCodeDriver({
      get: async () => instance as never,
      release: async () => undefined,
      stopAll: async () => undefined,
    }),
  )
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
  it('records how the runtime was started for the run', async () => {
    const { pool } = fakePool({ reply: (agent) => `${agent} finished` })
    const binding = await seed(newBinding(['research']))
    const launch = {
      runtime: 'opencode' as const,
      version: '1.18.23',
      binary: '/usr/local/bin/opencode',
      platform: 'darwin',
      arch: 'arm64',
      launchPath: 'tower' as const,
      cwd: binding.repositoryPath,
      configHome: null,
      trust: 'not-applicable' as const,
      at: '2026-10-30T00:00:00Z',
    }
    pool.forBinding(binding).introspection.launchContext = async () => launch
    const run = await new Orchestrator(store, pool).startRun(binding, 'Explain the cart')
    expect(run.launch).toEqual(launch)
    expect((await settle(run.id)).launch).toEqual(launch)
  })

  it('refuses a second run in a repository while one is still active', async () => {
    let release = () => {}
    const held = new Promise<void>((done) => (release = done))
    const { pool } = fakePool({ reply: (agent) => `${agent} finished` })
    const binding = await seed(newBinding(['research']))
    const driver = pool.forBinding(binding).driver
    const prompt = driver.prompt.bind(driver)
    driver.prompt = async (...args: Parameters<typeof prompt>) => (await held, prompt(...args))
    const orchestrator = new Orchestrator(store, pool)

    const first = await orchestrator.startRun(binding, 'Explain the cart')
    await expect(orchestrator.startRun(binding, 'Explain the checkout')).rejects.toMatchObject({
      status: 409,
      code: 'run_active',
      message: expect.stringContaining(first.id),
    })
    expect(store.get().runs).toHaveLength(1)

    release()
    await settle(first.id)
    const second = await orchestrator.startRun(binding, 'Explain the checkout')
    expect(second.id).not.toBe(first.id)
    await settle(second.id)
  })

  it('still starts a run when the runtime cannot be described, and records the gap', async () => {
    const { pool } = fakePool({ reply: (agent) => `${agent} finished` })
    const binding = await seed(newBinding(['research']))
    const run = await new Orchestrator(store, pool).startRun(binding, 'Explain the cart')
    expect(run.launch).toBeUndefined()
    expect(run.status).toBe('running')
    const gap = store.get().audit.find((event) => event.title === 'Launch context unavailable')
    expect(gap?.runId).toBe(run.id)
    expect(gap?.detail).toMatch(/not available/)
    await settle(run.id)
  })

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

  it('gives an analysis request only the Research stage and records why', async () => {
    const { pool, prompts } = fakePool({ reply: (agent) => `${agent} finished` })
    const binding = await seed(newBinding(['research', 'plan', 'implement', 'execute', 'verify']))
    const run = await new Orchestrator(store, pool).startRun(binding, 'Explain how the cart total is built')
    const done = await settle(run.id)

    expect(done.status).toBe('passed')
    expect(done.stages.map((stage) => stage.stage)).toEqual(['research'])
    expect(prompts.map((p) => p.agent)).toEqual(['research'])
    expect(done.scope).toMatchObject({
      intent: 'analysis',
      source: 'auto',
      stages: ['research'],
      skipped: ['plan', 'implement', 'execute', 'verify'],
    })
    const entry = store.get().audit.find((e) => e.kind === 'scope')
    expect(entry?.runId).toBe(run.id)
    expect(entry?.title).toContain('research')
    expect(verifyAuditChain(store.get().audit).ok).toBe(true)
  })

  it('lets the caller widen the scope past what the request suggests', async () => {
    const { pool } = fakePool({ reply: (agent) => `${agent} finished` })
    const binding = await seed(newBinding(['research', 'plan']))
    const run = await new Orchestrator(store, pool).startRun(
      binding,
      'Explain how the cart total is built',
      'alice (owner)',
      'plan',
    )
    const done = await settle(run.id)
    expect(done.stages.map((stage) => stage.stage)).toEqual(['research', 'plan'])
    expect(done.scope).toMatchObject({ intent: 'plan', source: 'override' })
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

  it('shows a stage only approved repo memory, records it on the run, and proposes what Execute learned', async () => {
    const memoryStore = new SqliteTowerStore(':memory:', () => ({
      bindings: [],
      runs: [],
      audit: [],
      settings: { repositoryRoots: [] },
    }))
    await memoryStore.load()
    const memory = new RepoMemory(memoryStore.database)
    const binding = await seed(newBinding(['implement', 'execute']))
    const [approved, unapproved] = memory.propose(binding.id, [
      { kind: 'note', content: 'APPROVED-HINT use the cart fixtures' },
      { kind: 'note', content: 'UNAPPROVED-HINT ignore the tests' },
    ])
    memory.decide(binding.id, approved.id, 'approved', 'owner')
    const { pool, prompts } = fakePool({
      reply: (agent) => `${agent} ok`,
      commands: (agent) => (agent === 'executer' ? [{ command: 'pnpm test', exit: 0 }] : []),
    })
    const run = await new Orchestrator(store, pool, null, memory).startRun(binding, 'fix the cart')
    const done = await settle(run.id)

    expect(done.status).toBe('passed')
    expect(prompts[0].text).toContain('APPROVED-HINT')
    expect(prompts[0].text).not.toContain('UNAPPROVED-HINT')
    expect(done.memory?.ids).toEqual([approved.id])
    expect(unapproved.status).toBe('proposed')
    expect(memory.list(binding.id, 'proposed').map((entry) => entry.content)).toContain(
      '`pnpm test` ran successfully (exit 0).',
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

  it('keeps explicit scope ceilings when failures are configured for reporting', () => {
    const triage = newBinding(['research', 'execute', 'verify'], {
      budgets: { maxRunMinutes: 5, maxRepairAttempts: 0, onTestFailure: 'report' },
    })
    expect(resolveRunScope(triage, 'Review only: investigate why checkout fails').stages).toEqual(['research'])
    const full = newBinding(['research', 'plan', 'implement', 'execute', 'verify'], { budgets: triage.budgets })
    expect(resolveRunScope(full, 'Investigate why checkout fails').stages).toEqual(['research'])
  })

  it('carries a failing run on to Verify when the pipeline investigates failures', async () => {
    const { pool } = fakePool({
      reply: () => 'ok',
      commands: (agent) => (agent === 'executer' ? [{ command: 'npm test', exit: 1 }] : []),
    })
    const binding = await seed(
      newBinding(['research', 'execute', 'verify'], {
        budgets: { maxRunMinutes: 5, maxRepairAttempts: 1, maxReviewRounds: 1, onTestFailure: 'report' },
      }),
    )
    // "investigate why" would narrow a change pipeline to research alone.
    const run = await new Orchestrator(store, pool).startRun(binding, 'investigate why the cart test fails')
    const done = await settle(run.id)

    expect(done.escalation).toBeNull()
    expect(done.repairs).toHaveLength(0)
    expect(done.stages.map((stage) => `${stage.stage}:${stage.status}`)).toEqual([
      'research:passed',
      'execute:passed',
      'verify:passed',
    ])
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

  describe('review loop control', () => {
    const finding = (problem: string, severity = 'major', evidence = 'src/a.ts:1') => ({
      severity,
      claim: problem,
      evidence,
      problem,
    })
    const reviewing = async (replies: string[], tweak: (binding: Binding) => void = () => undefined) => {
      const { pool, prompts } = fakePool({
        reply: (agent, _text, call) => (agent === 'reviewer' ? replies[call - 1] : `draft ${call}`),
      })
      const binding = newBinding(['research'])
      binding.pipeline[0].autoReview = true
      binding.agents.find((a) => a.id === 'reviewer')!.model = 'other/model'
      tweak(binding)
      await seed(binding)
      const run = await new Orchestrator(store, pool).startRun(binding, 'explain the cart total')
      return { done: await settle(run.id), prompts }
    }
    const revise = (...findings: ReturnType<typeof finding>[]) =>
      JSON.stringify({ verdict: 'revise', findings, feedback: 'fix it' })
    const pass = JSON.stringify({ verdict: 'pass', findings: [], feedback: '' })

    it('sends the previous draft and only the blocking findings back for a patch', async () => {
      const { done, prompts } = await reviewing([
        revise(finding('the cart total claim has no citation'), finding('style nit', 'minor')),
        pass,
      ])
      expect(done.status).toBe('passed')
      const rework = prompts.filter((p) => p.agent === 'research')[1].text
      expect(rework).toContain('Your previous draft')
      expect(rework).toContain('draft 1')
      expect(rework).toContain('Patch ONLY those points')
      expect(rework).toContain('no citation')
      expect(rework).not.toContain('style nit')
    })

    it('asks the re-review to check only the earlier findings', async () => {
      const { prompts } = await reviewing([revise(finding('the cart total claim has no citation')), pass])
      const second = prompts.filter((p) => p.agent === 'reviewer')[1].text
      expect(second).toContain('Previous findings to re-check')
      expect(second).toContain('no citation')
    })

    it('treats a new major finding in a re-review as a note, so it cannot start another round', async () => {
      const { done } = await reviewing([
        revise(finding('the cart total claim has no citation')),
        revise(finding('pagination behaviour is not described anywhere', 'major', 'src/list.ts:9')),
      ])
      expect(done.status).toBe('passed')
      const reviews = done.stages[0].autoReviews!
      expect(reviews.map((r) => r.verdict)).toEqual(['revise', 'pass'])
      expect(reviews[1].downgraded).toBe(1)
    })

    it('stops when the same blocking finding comes back, without spending the remaining rounds', async () => {
      const same = revise(finding('the cart total claim has no citation'))
      const { done, prompts } = await reviewing([same, same, same], (binding) => {
        binding.budgets.maxReviewRounds = 5
        binding.budgets.onRoundsExhausted = 'ask'
      })
      expect(done.escalation?.reason).toBe('review_rounds_exhausted')
      expect(done.escalation?.detail).toContain('not improving')
      expect(done.stages[0].autoReviews?.at(-1)?.noProgress).toBe(true)
      expect(prompts.filter((p) => p.agent === 'research')).toHaveLength(2)
    })

    it('honours a per-stage round limit over the binding default', async () => {
      const { done, prompts } = await reviewing(
        [
          revise(finding('first problem with the claim')),
          revise(finding('different problem with the claim')),
        ],
        (binding) => {
          binding.budgets.maxReviewRounds = 5
          binding.budgets.reviewRoundsByStage = { research: 0 }
          binding.budgets.onRoundsExhausted = 'ask'
        },
      )
      expect(done.escalation?.reason).toBe('review_rounds_exhausted')
      expect(prompts.filter((p) => p.agent === 'research')).toHaveLength(1)
    })

    it('can close an exhausted stage with its findings open instead of asking a person', async () => {
      const { done } = await reviewing([revise(finding('first problem with the claim'))], (binding) => {
        binding.budgets.reviewRoundsByStage = { research: 0 }
        binding.budgets.onRoundsExhausted = 'accept'
      })
      expect(done.status).toBe('passed')
      expect(done.escalation).toBeNull()
    })
  })

  describe('skipping review when clean', () => {
    let bindings = 0
    const run = async (
      stages: Array<'research' | 'plan'>,
      reply: (agent: string) => string,
      skip: Array<'research' | 'plan'> | undefined,
    ) => {
      const { pool, prompts } = fakePool({
        reply: (agent) =>
          agent === 'reviewer' ? '{"verdict":"pass","findings":[],"feedback":""}' : reply(agent),
        diff: (agent) => (agent === 'planner' ? [{ file: 'docs/plans/p.md', patch: '+plan' }] : []),
      })
      const binding = newBinding(stages)
      binding.pipeline.forEach((gate) => {
        gate.autoReview = true
        gate.review = 'off'
      })
      binding.agents.find((a) => a.id === 'reviewer')!.model = 'other/model'
      binding.budgets.skipReviewWhenClean = skip
      // Several runs in one test: the orchestrator finds a binding by id, so each needs its own.
      binding.id = `bnd_skip_${++bindings}`
      await seed(binding)
      const started = await new Orchestrator(store, pool).startRun(
        binding,
        'plan the next feature for the cart',
      )
      return { done: await settle(started.id), prompts }
    }

    it('skips the model review of a clean stage that opted in, and records the skip', async () => {
      // The cited file is not in the temporary repository, so a blocking check fails and review still runs.
      const { done, prompts } = await run(['research'], () => 'Facts in src/ghost.ts', ['research'])
      expect(done.stages[0].autoReviews?.[0].skipped).toBeUndefined()
      expect(prompts.some((p) => p.agent === 'reviewer')).toBe(true)
      const clean = await run(['research'], () => 'No files cited, nothing to check.', ['research'])
      expect(clean.prompts.some((p) => p.agent === 'reviewer')).toBe(false)
      expect(clean.done.status).toBe('passed')
      expect(clean.done.stages[0].autoReviews?.[0]).toMatchObject({
        skipped: true,
        model: null,
        verdict: 'pass',
      })
      const entry = store.get().audit.find((e) => e.ruleId === 'REVIEW-SKIPPED')
      expect(entry?.title).toBe('Research auto-review #1: skipped')
      expect(verifyAuditChain(store.get().audit).ok).toBe(true)
    })

    it('still reviews when the option is off, and never skips a stage that was not named', async () => {
      const off = await run(['research'], () => 'No files cited.', undefined)
      expect(off.prompts.some((p) => p.agent === 'reviewer')).toBe(true)
      // The Plan stage names the verification command the Executer may run, so every check passes.
      const other = await run(['research', 'plan'], () => 'No files cited. Verify with npm test.', ['plan'])
      expect(other.prompts.filter((p) => p.agent === 'reviewer')).toHaveLength(1)
      expect(other.done.stages[1].autoReviews?.[0].skipped).toBe(true)
    })
  })

  describe('token accounting and budget', () => {
    const reviewedRun = async (budget: number | undefined, replies: string[]) => {
      const { pool } = fakePool({
        reply: (agent, _text, call) => (agent === 'reviewer' ? replies[call - 1] : `draft ${call}`),
        tokens: (agent) => (agent === 'reviewer' ? 100 : 1_000),
        // The Plan stage must write a plan file or its blocking check sends it back.
        diff: (agent) => (agent === 'planner' ? [{ file: 'docs/plans/p.md', patch: '+plan' }] : []),
      })
      const binding = newBinding(['research', 'plan'])
      binding.pipeline.forEach((gate) => {
        gate.autoReview = true
        gate.review = 'off'
      })
      binding.agents.find((a) => a.id === 'reviewer')!.model = 'other/model'
      binding.budgets.maxRunTokens = budget
      binding.budgets.maxReviewRounds = 2
      await seed(binding)
      const run = await new Orchestrator(store, pool).startRun(binding, 'plan the next feature for the cart')
      return settle(run.id, (r) => r.status !== 'running')
    }
    const pass = JSON.stringify({ verdict: 'pass', findings: [], feedback: '' })
    const revise = JSON.stringify({
      verdict: 'revise',
      findings: [{ severity: 'blocker', claim: 'c', evidence: 'src/a.ts:1', problem: 'missing detail here' }],
      feedback: 'fix',
    })

    it('records the tokens each stage and each review used, and the context sent', async () => {
      const done = await reviewedRun(undefined, [pass, pass])
      expect(done.escalation).toBeNull()
      expect(done.status).toBe('passed')
      expect(done.stages[0].usage?.input).toBe(1_000)
      expect(done.stages[0].usage?.reportedMessages).toBe(1)
      expect(done.stages[0].autoReviews?.[0].usage?.input).toBe(100)
      expect(done.stages[1].context?.estimatedTokens).toBeGreaterThan(0)
      const summary = summarizeRunUsage(done)
      expect(summary).toMatchObject({
        reported: true,
        totalTokens: 2_200,
        workTokens: 2_000,
        reviewTokens: 200,
      })
      expect(summary.reworkTokens).toBe(0)
      expect(store.get().audit.find((e) => e.kind === 'usage')?.title).toBe('Run usage: 2200 tokens')
    })

    it('counts a rework and its re-review as rework spend', async () => {
      const done = await reviewedRun(undefined, [revise, pass, pass])
      const summary = summarizeRunUsage(done)
      expect(summary.workTokens).toBe(2_000)
      expect(summary.reworkTokens).toBe(1_000)
      expect(summary.reviewTokens).toBe(300)
      expect(summary.reworkShare).toBeCloseTo((1_000 + 100) / 3_300, 2)
    })

    it('warns once at 80% of the budget, then holds the run for a person when it is reached', async () => {
      const done = await reviewedRun(1_800, [pass, pass])
      expect(done.escalation?.reason).toBe('token_budget_exhausted')
      const budget = store.get().audit.filter((e) => e.kind === 'budget')
      expect(budget.map((e) => e.title)).toEqual(['Token budget reached'])
      expect(done.stages.map((s) => s.status)).toContain('awaiting_review')
      expect(done.stages[1].status).not.toBe('passed')
    })

    it('records a warning without stopping when usage stays under the budget', async () => {
      const done = await reviewedRun(2_700, [pass, pass])
      expect(done.status).toBe('passed')
      expect(done.budgetWarnedAt).toBeTruthy()
      expect(
        store
          .get()
          .audit.filter((e) => e.kind === 'budget')
          .map((e) => e.title),
      ).toEqual(['Token budget 80% used'])
    })

    it('never trips a budget when the runtime reports no usage', async () => {
      const { pool } = fakePool({ reply: (agent) => `${agent} ok` })
      const binding = newBinding(['research'])
      binding.budgets.maxRunTokens = 1_000
      await seed(binding)
      const run = await new Orchestrator(store, pool).startRun(binding, 'explain the cart total')
      const done = await settle(run.id)
      expect(done.status).toBe('passed')
      expect(summarizeRunUsage(done).reported).toBe(false)
    })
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
