// @vitest-environment node
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Binding, Run, TowerState } from '../src/types.js'
import { ArtifactStore } from './artifact-store.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from './catalog.js'
import { EvidenceRepository } from './evidence-repo.js'
import { buildEvidenceV2, verifyBundleV2 } from './export-v2.js'
import { buildFailures } from './failures.js'
import { ingestReport } from './ingestion/pipeline.js'
import { createInspector } from './inspector.js'
import { OpenCodeDriver } from './runtime/opencode.js'
import { staticRuntimes } from './runtime/registry.js'
import { Orchestrator } from './orchestrator.js'
import { SqliteTowerStore } from './sqlite-store.js'

/**
 * The plan's end-to-end story in one test, with a scripted runtime: a failure, an investigation,
 * a pause and review, an authorized repair, verification evidence, and an export that checks out.
 */
describe('failure to verified export', () => {
  it('keeps every step attributable and every failed attempt, and exports a record that verifies', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ct-journey-'))
    const store = new SqliteTowerStore(join(dir, 'tower.db'), (): TowerState => ({
      bindings: [],
      runs: [],
      audit: [],
      settings: { repositoryRoots: [] },
    }))
    await store.load()
    const inspector = createInspector(store.database)
    const evidence = new EvidenceRepository(store.database)
    const artifacts = new ArtifactStore(join(dir, 'artifacts'))

    // A scripted runtime: Execute fails the first time and passes the second.
    let call = 0
    const sessions = new Map<string, number>()
    let counter = 0
    const instance = {
      providers: async () => ({ providers: [] }),
      createSession: async () => ({ id: `ses_${++counter}` }),
      prompt: async (sessionId: string, agent: string) => {
        if (agent === 'executer') sessions.set(sessionId, ++call)
        return { info: { id: 'm', role: 'assistant' }, parts: [{ type: 'text', text: `${agent} done` }] }
      },
      abort: async () => true,
      diff: async () => [],
      messages: async (sessionId: string) => [
        {
          info: { id: 'm', role: 'assistant' },
          parts: sessions.has(sessionId)
            ? [
                {
                  type: 'tool',
                  tool: 'bash',
                  state: {
                    status: 'completed',
                    input: { command: 'npm test' },
                    metadata: { exit: sessions.get(sessionId) === 1 ? 1 : 0, output: '' },
                  },
                },
              ]
            : [],
        },
      ],
    }
    const pool = staticRuntimes(
      new OpenCodeDriver({
        get: async () => instance as never,
        release: async () => undefined,
        stopAll: async () => undefined,
      }),
    )
    const binding = {
      id: 'bnd_j',
      repositoryName: 'shop',
      repositoryPath: '/tmp/shop',
      status: 'published',
      policyVersion: 1,
      defaultModel: 'p/m',
      agents: cloneBuiltInAgents(),
      pipeline: structuredClone(DEFAULT_PIPELINE).map((g) => ({
        ...g,
        enabled: g.stage === 'implement' || g.stage === 'execute',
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
      governance: { requireInstructionApproval: false, repairAuthorization: 'human' },
      lastDeployment: {
        compilerVersion: 9,
        deployedAt: 'then',
        instructions: [],
        skills: [],
        verification: { ok: true },
      },
    } as unknown as Binding
    await store.update((s) => void s.bindings.push(binding))
    const orchestrator = new Orchestrator(store, pool, inspector)
    const get = (): Run => store.get().runs[0]
    const until = async (done: (run: Run) => boolean) => {
      for (let i = 0; i < 500; i++) {
        if (done(get())) return get()
        await new Promise((r) => setTimeout(r, 10))
      }
      throw new Error(`stuck at ${get().status}`)
    }
    const owner = { actorId: 'tok_owner', actorRole: 'owner' }
    const reviewer = { actorId: 'tok_rev', actorRole: 'reviewer' }
    const submit = (run: Run, attemptId: string, tests: unknown[]) =>
      ingestReport(
        { store, evidence, artifacts, trace: inspector.trace, evidenceRoots: [] },
        {
          run,
          format: 'generic',
          body: JSON.stringify({ schema: 1, framework: 'runner', tests }),
          attemptId,
          manifest: [],
          idempotencyKey: null,
          submitter: { kind: 'manual', id: 'tok_owner', name: 'dana', role: 'owner', actor: 'dana (owner)' },
        },
      )

    // 1. The run fails Execute and stops for a person to authorize a repair.
    await orchestrator.startRun(binding, 'Fix the discount total', 'alice (owner)')
    const stopped = await until((r) => r.status === 'awaiting_review')
    expect(stopped.escalation?.reason).toBe('repair_authorization')
    const failedAttempt = stopped.stages.find((s) => s.stage === 'execute')!.attemptId!

    // 2. Investigation: structured evidence turns "npm test exited 1" into an assertion failure.
    await submit(stopped, failedAttempt, [
      { suite: 'cart', name: 'discount', status: 'failed', error: { message: 'expect(90).toBe(95)' } },
    ])
    const asRun = () => ({
      run: get(),
      stored: evidence.failuresForRun(get().id),
      results: evidence.allResultsForRun(get().id),
      receipts: evidence.receiptsForRun(get().id),
      coverage: inspector.trace.coverage(get().id),
    })
    const during = buildFailures(asRun())
    expect(during.find((f) => f.source === 'command')!.refinedBy).toBeTruthy()
    expect(during.find((f) => f.source === 'test')).toMatchObject({
      category: 'test_assertion',
      resolution: 'open',
    })
    expect(get().status).toBe('awaiting_review')

    // 3. A reviewer puts a hold on it; nobody can slip a repair past the hold.
    await orchestrator.pause(get().id, 'Wait for the owner to look at this', 'bob (reviewer)', reviewer)
    await expect(
      orchestrator.authorizeRepair(get().id, 'Go ahead and retry it', 'dana (owner)', owner),
    ).rejects.toMatchObject({ code: 'on_hold' })
    await expect(
      orchestrator.review(get().id, 'execute', 'approved', 'Just let it through', 'bob (reviewer)', reviewer),
    ).rejects.toMatchObject({ code: 'use_repair' })

    // 4. The owner lifts the hold and authorizes the repair; the failed attempt is preserved.
    await orchestrator.resume(get().id, 'Reviewed the failure, retry is reasonable', 'dana (owner)', owner)
    await orchestrator.authorizeRepair(
      get().id,
      'Discount rounding looks like the cause',
      'dana (owner)',
      owner,
    )
    const done = await until((r) => r.status === 'passed')
    expect(done.repairs).toHaveLength(1)
    expect(done.attempts!.map((a) => `${a.stage.stage}#${a.ordinal}`)).toEqual(['implement#1', 'execute#1'])
    expect(done.attempts!.find((a) => a.stage.stage === 'execute')!.stage.commands[0].exit).toBe(1)
    const passingAttempt = done.stages.find((s) => s.stage === 'execute')!.attemptId!
    expect(passingAttempt).not.toBe(failedAttempt)

    // 5. Verification evidence for the new attempt resolves the failure; the run was already decided without it.
    await submit(done, passingAttempt, [{ suite: 'cart', name: 'discount', status: 'passed' }])
    const resolved = buildFailures(asRun()).find((f) => f.source === 'test')!
    expect(resolved).toMatchObject({ resolution: 'resolved', resolvedBy: { attemptId: passingAttempt } })
    expect(get().status).toBe('passed')

    // 6. The export carries all of it, and verifies; tampering with any part is caught separately.
    const bundle = (await buildEvidenceV2(
      { state: store.get(), audit: inspector.audit, trace: inspector.trace, evidence, artifacts },
      get().id,
    ))!
    expect(bundle.attempts).toHaveLength(2)
    expect(bundle.run.repairs).toHaveLength(1)
    expect(bundle.snapshot.available).toBe(true)
    expect(bundle.tests.executions).toHaveLength(2)
    const actions = get().control!.requests.map((r) => `${r.action}:${r.actorRole}`)
    expect(actions).toEqual(['pause:reviewer', 'resume:owner', 'repair:owner'])
    expect(bundle.audit.filter((e) => e.ruleId?.startsWith('CONTROL-')).map((e) => e.reason)).toEqual(
      expect.arrayContaining([
        'Wait for the owner to look at this',
        'Reviewed the failure, retry is reasonable',
        'Discount rounding looks like the cause',
      ]),
    )
    expect(bundle.audit.find((e) => e.ruleId === 'CONTROL-REPAIR')).toMatchObject({
      actorId: 'tok_owner',
      actorRole: 'owner',
    })

    const check = await verifyBundleV2(bundle)
    expect(check.digest.ok).toBe(true)
    expect(check.chain.ok).toBe(true)
    const forged = structuredClone(bundle)
    forged.audit.find((e) => e.ruleId === 'CONTROL-REPAIR')!.reason = 'Nobody authorized this'
    const caught = await verifyBundleV2(forged)
    expect(caught.digest.ok).toBe(false)
    expect(caught.chain.ok).toBe(false)
    store.close()
  })
})
