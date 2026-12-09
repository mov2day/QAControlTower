// @vitest-environment node
import { readFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Binding, Run, TowerState } from '../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from './catalog.js'
import { Orchestrator } from './orchestrator.js'
import { staticRuntimes } from './runtime/registry.js'
import { Store } from './store.js'
import { FakeRuntimeDriver } from './testing/fake-runtime.js'
import { summarizeRunUsage } from './usage.js'

/**
 * The orchestrator, the stage reviewer, the usage ledger and the token budget running on a runtime that is
 * not OpenCode: nothing in this file, or in what it runs, may depend on OpenCode's types.
 */

let store: Store<TowerState>

const bindingFor = (stages: string[]): Binding => {
  const agents = cloneBuiltInAgents()
  agents.find((agent) => agent.id === 'reviewer')!.model = 'other/model'
  return {
    id: 'bnd_runtime',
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
      autoReview: true,
    })),
    budgets: { maxRunMinutes: 5, maxRepairAttempts: 1, maxReviewRounds: 2, maxRunTokens: 100_000 },
    reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
    revokedSkills: [],
    createdAt: '',
    updatedAt: '',
    publishedAt: null,
    revocation: null,
    lastDeployment: null,
  }
}

const settle = async (runId: string): Promise<Run> => {
  for (let i = 0; i < 400; i++) {
    const run = store.get().runs.find((entry) => entry.id === runId)!
    if (run.status !== 'running') return run
    await new Promise((done) => setTimeout(done, 10))
  }
  throw new Error('run did not settle')
}

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ct-runtime-'))
  store = new Store<TowerState>(join(dir, 'tower.json'), () => ({
    bindings: [],
    runs: [],
    audit: [],
    settings: { repositoryRoots: [] },
  }))
  await store.load()
})

const pass = JSON.stringify({ verdict: 'pass', findings: [], feedback: '' })
const revise = JSON.stringify({
  verdict: 'revise',
  findings: [{ severity: 'blocker', claim: 'c', evidence: 'src/a.ts:1', problem: 'missing detail here' }],
  feedback: 'add detail',
})

describe('a pipeline on a runtime that is not OpenCode', () => {
  it('records the requested model as soon as a stage starts, even if the runtime fails', async () => {
    const driver = new FakeRuntimeDriver()
    driver.prompt = async () => {
      throw new Error('runtime unavailable')
    }
    const binding = bindingFor(['research'])
    await store.update((state) => {
      state.bindings.push(binding)
    })
    const run = await new Orchestrator(store, staticRuntimes(driver)).startRun(binding, 'explain the cart')
    const done = await settle(run.id)
    expect(done.stages[0]).toMatchObject({
      requestedModel: 'prov/model',
      observedModel: null,
      status: 'failed',
    })
  })

  it('records requested and reported models for stages and independent reviews', async () => {
    const driver = new FakeRuntimeDriver({ reply: (agent) => (agent === 'reviewer' ? pass : 'draft') })
    const prompt = driver.prompt.bind(driver)
    driver.prompt = async (path, session, request) => ({
      ...(await prompt(path, session, request)),
      observedModel: request.agent === 'reviewer' ? 'actual/reviewer' : 'actual/stage',
    })
    const binding = bindingFor(['research'])
    await store.update((state) => {
      state.bindings.push(binding)
    })
    const run = await new Orchestrator(store, staticRuntimes(driver)).startRun(binding, 'explain the cart')
    const done = await settle(run.id)
    expect(done.stages[0]).toMatchObject({ requestedModel: 'prov/model', observedModel: 'actual/stage' })
    expect(done.stages[0].autoReviews?.[0]).toMatchObject({
      model: 'other/model',
      observedModels: ['actual/reviewer'],
    })
    const mismatches = store.get().audit.filter((event) => event.kind === 'model-mismatch')
    expect(mismatches).toHaveLength(2)
    expect(mismatches.map((event) => event.detail)).toEqual(
      expect.arrayContaining([
        'Requested prov/model; the runtime reported actual/stage.',
        'Requested other/model; the runtime reported actual/reviewer.',
      ]),
    )
  })

  it('does not record a mismatch when reported models match the requests', async () => {
    const driver = new FakeRuntimeDriver({ reply: (agent) => (agent === 'reviewer' ? pass : 'draft') })
    const prompt = driver.prompt.bind(driver)
    driver.prompt = async (path, session, request) => ({
      ...(await prompt(path, session, request)),
      ...(request.model ? { observedModel: request.model } : {}),
    })
    const binding = bindingFor(['research'])
    await store.update((state) => {
      state.bindings.push(binding)
    })
    const run = await new Orchestrator(store, staticRuntimes(driver)).startRun(binding, 'explain the cart')
    expect((await settle(run.id)).status).toBe('passed')
    expect(store.get().audit.some((event) => event.kind === 'model-mismatch')).toBe(false)
  })

  it('runs Research and Plan with a review round, measured usage and a budget', async () => {
    const reviews: string[] = [revise, pass, pass]
    const driver = new FakeRuntimeDriver({
      reply: (agent, _text, call) => (agent === 'reviewer' ? reviews[call - 1] : `${agent} draft ${call}`),
      changed: (agent) => (agent === 'planner' ? [{ file: 'docs/plans/p.md', patch: '+plan' }] : []),
      tokens: (agent) => (agent === 'reviewer' ? 100 : 1_000),
    })
    const binding = bindingFor(['research', 'plan'])
    await store.update((state) => {
      state.bindings.push(binding)
    })
    const run = await new Orchestrator(store, staticRuntimes(driver)).startRun(
      binding,
      'plan the next feature for the cart',
    )
    const done = await settle(run.id)

    expect(done.status).toBe('passed')
    expect(done.stages.map((stage) => [stage.stage, stage.status])).toEqual([
      ['research', 'passed'],
      ['plan', 'passed'],
    ])
    // Research was sent back once: the second attempt is a patch of the first draft.
    expect(driver.prompts.filter((p) => p.agent === 'research')).toHaveLength(2)
    expect(driver.prompts.filter((p) => p.agent === 'research')[1].text).toContain('research draft 1')
    expect(done.stages[0].autoReviews?.map((review) => review.verdict)).toEqual(['revise', 'pass'])
    expect(done.attempts).toHaveLength(1)
    // Plan's changed file came through the driver's evidence.
    expect(done.stages[1].changedFiles).toEqual(['docs/plans/p.md'])
    // Usage the driver reported is on the stages and in the ledger summary.
    const summary = summarizeRunUsage(done)
    expect(summary).toMatchObject({
      reported: true,
      workTokens: 2_000,
      reworkTokens: 1_000,
      reviewTokens: 300,
    })
    expect(driver.aborts).toEqual([])
    expect(store.get().audit.some((event) => event.kind === 'model-mismatch')).toBe(false)
  })

  it('holds the run for a person when the driver reports usage past the token budget', async () => {
    const driver = new FakeRuntimeDriver({
      reply: (agent) => (agent === 'reviewer' ? pass : `${agent} done`),
      tokens: () => 60_000,
    })
    const binding = bindingFor(['research', 'plan'])
    await store.update((state) => {
      state.bindings.push(binding)
    })
    const run = await new Orchestrator(store, staticRuntimes(driver)).startRun(
      binding,
      'plan the next feature for the cart',
    )
    for (let i = 0; i < 400 && !store.get().runs[0].escalation; i++) {
      await new Promise((done) => setTimeout(done, 10))
    }
    const held = store.get().runs.find((entry) => entry.id === run.id)!
    expect(held.escalation?.reason).toBe('token_budget_exhausted')
  })

  it('aborts the running session through the driver when the run is stopped', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const driver = new FakeRuntimeDriver({ reply: () => 'late' })
    const slow = driver.prompt.bind(driver)
    driver.prompt = async (repo, sessionId, request) => {
      await gate
      return slow(repo, sessionId, request)
    }
    const binding = bindingFor(['research'])
    binding.pipeline[0].autoReview = false
    await store.update((state) => {
      state.bindings.push(binding)
    })
    const orchestrator = new Orchestrator(store, staticRuntimes(driver))
    const run = await orchestrator.startRun(binding, 'explain the cart total')
    for (let i = 0; i < 200 && !store.get().runs[0].stages[0].sessionId; i++) {
      await new Promise((done) => setTimeout(done, 10))
    }
    await orchestrator.cancel(run.id, 'stop', 'tester')
    expect(driver.aborts.map((a) => a.repositoryPath)).toEqual(['/tmp/demo'])
    release()
  })

  it('does not import OpenCode in this file', () => {
    const imports = readFileSync(new URL(import.meta.url), 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('import '))
    expect(imports.filter((line) => /opencode/i.test(line))).toEqual([])
  })
})
