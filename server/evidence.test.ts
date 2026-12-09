import { describe, expect, it } from 'vitest'
import type { Binding, Run, TowerState } from '../src/types.js'
import { appendAudit } from './audit.js'
import { buildEvidence, evidenceMarkdown, verifyEvidence } from './evidence.js'
import { canonicalJson } from './hash.js'

const run = {
  id: 'run_1',
  bindingId: 'bnd_1',
  repositoryPath: '/r',
  repositoryName: 'shop',
  policyVersion: 3,
  task: 'Generate a cart test',
  status: 'passed',
  repairs: [],
  escalation: null,
  startedAt: '2026-01-01T00:00:00Z',
  endedAt: '2026-01-01T00:05:00Z',
  snapshot: {
    schema: 1,
    hash: 'f'.repeat(64),
    capturedAt: '2026-01-01T00:00:00Z',
    bindingId: 'bnd_1',
    policyVersion: 3,
    compilerVersion: 9,
    deployedAt: 'd',
    instructions: [{ agentId: 'implementer', hash: 'b'.repeat(64) }],
    skills: [{ id: 'cart-domain', hash: 'a'.repeat(64) }],
    verificationOk: true,
    orgPolicyHash: '',
    configHash: null,
    defaultModel: null,
    agents: [],
    pipeline: [],
    budgets: { maxRunMinutes: 5, maxRepairAttempts: 1 },
  },
  stages: [
    {
      stage: 'implement',
      agentId: 'implementer',
      status: 'passed',
      sessionId: 's',
      startedAt: null,
      endedAt: null,
      output: 'wrote a test ``` with a fence',
      diff: '+test',
      denials: [{ at: 't', tool: 'edit', ruleId: 'PATH-DENIED', target: 'src/cart.ts', detail: '' }],
      commands: [{ command: 'npm test', exit: 0, output: '' }],
      flags: [],
      changedFiles: ['tests/generated/cart.spec.ts'],
      review: null,
      error: null,
    },
  ],
} as unknown as Run

const stateWith = (): TowerState => {
  const state: TowerState = {
    bindings: [
      {
        id: 'bnd_1',
        lastDeployment: {
          compilerVersion: 99,
          deployedAt: 'd',
          skills: [{ id: 'cart-domain', hash: 'a'.repeat(64) }],
          instructions: [{ agentId: 'implementer', hash: 'b'.repeat(64) }],
          verification: { ok: true },
        },
      } as unknown as Binding,
    ],
    runs: [run],
    audit: [],
    settings: { repositoryRoots: [] },
  }
  for (const runId of ['run_1', 'run_2', 'run_1']) {
    appendAudit(state, {
      kind: 'system',
      title: `e-${runId}`,
      detail: '',
      bindingId: 'bnd_1',
      runId,
      stage: null,
      policyVersion: 3,
      ruleId: null,
      actor: 'alice',
    })
  }
  return state
}

describe('evidence bundle', () => {
  it('collects the run, its policy snapshot and only its own audit events, oldest first', () => {
    const bundle = buildEvidence(stateWith(), 'run_1', new Date('2026-02-01T00:00:00Z'))!
    expect(bundle.policy).toMatchObject({ version: 3, compilerVersion: 9, verificationOk: true })
    expect(bundle.policy.skills).toEqual([{ id: 'cart-domain', hash: 'a'.repeat(64) }])
    expect(bundle.audit.map((e) => e.title)).toEqual(['e-run_1', 'e-run_1'])
    expect(bundle.audit[0].at <= bundle.audit[1].at).toBe(true)
    expect(bundle.auditChainIntact).toBe(true)
    expect(bundle.stages[0].denials[0].ruleId).toBe('PATH-DENIED')
  })

  it('never substitutes the latest deployment for a run without a snapshot', () => {
    const legacy = { ...run, snapshot: undefined } as unknown as Run
    const state = { ...stateWith(), runs: [legacy] }
    const bundle = buildEvidence(state, 'run_1')!
    expect(bundle.policy).toMatchObject({
      snapshotAvailable: false,
      compilerVersion: null,
      deployedAt: null,
      verificationOk: null,
      instructions: [],
      skills: [],
    })
    expect(evidenceMarkdown(bundle)).toContain('snapshot unavailable')
  })

  it('exports preserved attempts', () => {
    const attempt = {
      id: 'att_1',
      stage: { ...run.stages[0], output: 'first try' },
      ordinal: 1,
      cause: 'initial',
      supersededBy: 'repair',
    }
    const withAttempts = { ...run, attempts: [attempt] } as unknown as Run
    const bundle = buildEvidence({ ...stateWith(), runs: [withAttempts] }, 'run_1')!
    expect(bundle.attempts[0].stage.output).toBe('first try')
    expect(evidenceMarkdown(bundle)).toContain('first try')
  })

  it('returns null for an unknown run', () => {
    expect(buildEvidence(stateWith(), 'nope')).toBeNull()
  })

  it('has a digest that detects any alteration', () => {
    const bundle = buildEvidence(stateWith(), 'run_1')!
    expect(verifyEvidence(bundle)).toBe(true)
    expect(verifyEvidence(JSON.parse(JSON.stringify(bundle)))).toBe(true)
    const tampered = structuredClone(bundle)
    tampered.stages[0].denials = []
    expect(verifyEvidence(tampered)).toBe(false)
  })

  it('renders markdown with the denial, command and policy hashes, neutralising code fences', () => {
    const md = evidenceMarkdown(buildEvidence(stateWith(), 'run_1')!)
    expect(md).toContain('# Run evidence: run_1')
    expect(md).toContain('edit on `src/cart.ts` [PATH-DENIED]')
    expect(md).toContain('`npm test` → exit 0')
    expect(md).toContain('cart-domain (aaaaaaaaaaaa)')
    expect(md).not.toContain('test ```') // a stray fence inside output cannot close the block early
    expect((md.match(/^```$/gm) ?? []).length % 2).toBe(0)
  })
})

describe('canonicalJson', () => {
  it('is independent of key order and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 1, c: undefined }] })).toBe(
      canonicalJson({ a: [{ c: undefined, d: 1 }], b: 1 }),
    )
    expect(canonicalJson({ a: undefined, b: 2 })).toBe('{"b":2}')
  })
})
