import { describe, expect, it } from 'vitest'
import type { Binding, PolicyFileStatus } from '../types'
import { canStartRun, computeReadiness, untilExpiry, type ReadinessInput } from './readiness'

const NOW = Date.parse('2026-03-01T12:00:00Z')
const inMinutes = (m: number) => new Date(NOW + m * 60_000).toISOString()

const binding = (overrides: Record<string, unknown> = {}): Binding =>
  ({
    id: 'b',
    status: 'published',
    policyVersion: 3,
    lastDeployment: { verification: { ok: true } },
    instructionVersions: [],
    ...overrides,
  }) as unknown as Binding

const input = (overrides: Partial<ReadinessInput> = {}): ReadinessInput => ({
  binding: binding(),
  policy: { state: 'valid', expiresAt: inMinutes(23 * 60) } as PolicyFileStatus,
  skillDrift: [],
  orgStale: false,
  compilerStale: false,
  emergency: false,
  now: NOW,
  ...overrides,
})

const labels = (i: ReadinessInput) => computeReadiness(i).lamps.map((lamp) => lamp.label)

describe('untilExpiry', () => {
  it('reads naturally across scales', () => {
    expect(untilExpiry(inMinutes(40), NOW)).toBe('in 40 min')
    expect(untilExpiry(inMinutes(180), NOW)).toBe('in 3 h')
    expect(untilExpiry(inMinutes(60 * 24 * 5), NOW)).toBe('in 5 days')
    expect(untilExpiry(inMinutes(-5), NOW)).toBe('now')
    expect(untilExpiry('garbage', NOW)).toBe('now')
  })
})

describe('computeReadiness', () => {
  it('says ready when everything is healthy, with every lamp green', () => {
    const { lamps, next } = computeReadiness(input())
    expect(lamps.every((lamp) => lamp.state === 'ok')).toBe(true)
    expect(labels(input())).toContain('Published as v3')
    expect(labels(input())).toContain('Signed, renews in 23 h')
    expect(next).toEqual({ text: 'Ready. Describe a task to start a run.', tab: null })
  })

  it('shows only what is true for a repository that was never published', () => {
    const draft = input({ binding: binding({ status: 'draft', lastDeployment: null }), policy: null })
    expect(labels(draft)).toEqual(['Not enforced yet', 'Instructions approved'])
    expect(computeReadiness(draft).next.text).toMatch(/Not enforced yet/)
  })

  it('puts a failed OpenCode check first and points at the Checks tab', () => {
    const failed = input({
      binding: binding({ lastDeployment: { verification: { ok: false } } }),
      orgStale: true,
    })
    expect(computeReadiness(failed).next).toMatchObject({ tab: 'checks' })
    expect(computeReadiness(failed).lamps.find((l) => l.id === 'verification')?.state).toBe('blocked')
  })

  it('flags a policy that cannot be trusted as blocked', () => {
    for (const state of ['expired', 'tampered', 'unsigned'] as const) {
      const result = computeReadiness(input({ policy: { state } as PolicyFileStatus }))
      expect(result.lamps.find((l) => l.id === 'signature')?.state).toBe('blocked')
      expect(result.next.text).toMatch(/cannot be trusted/)
    }
  })

  it('treats grace as attention and a restrictive policy as never expiring', () => {
    expect(
      computeReadiness(input({ policy: { state: 'grace' } as PolicyFileStatus })).lamps.find(
        (l) => l.id === 'signature',
      )?.state,
    ).toBe('attention')
    expect(labels(input({ policy: { state: 'valid', expiresAt: null } as PolicyFileStatus }))).toContain(
      'Signed, does not expire',
    )
  })

  it('names the changed skill and the stale organisation policy', () => {
    expect(labels(input({ skillDrift: ['checkout-domain'] }))).toContain('Skill changed: checkout-domain')
    expect(computeReadiness(input({ skillDrift: ['x'] })).next.tab).toBe('skills')
    expect(computeReadiness(input({ orgStale: true })).next.text).toMatch(/organisation policy changed/)
  })

  it('counts instruction changes awaiting approval and sends the author to Agents when approval is required', () => {
    const draft = binding({
      governance: { requireInstructionApproval: true },
      instructionVersions: [
        { agentId: 'planner', version: 1, status: 'approved' },
        { agentId: 'planner', version: 2, status: 'draft' },
        { agentId: 'research', version: 1, status: 'approved' },
      ],
    })
    const result = computeReadiness(input({ binding: draft }))
    expect(result.lamps.find((l) => l.id === 'instructions')).toMatchObject({
      state: 'attention',
      label: '1 instruction change needs approval',
    })
    expect(result.next).toMatchObject({ tab: 'agents' })
  })

  it('lets an emergency deny and a revocation override everything', () => {
    expect(computeReadiness(input({ emergency: true })).next.text).toMatch(/emergency deny/)
    expect(computeReadiness(input({ binding: binding({ status: 'revoked' }) })).next.text).toMatch(/revoked/)
    expect(labels(input({ emergency: true }))[0]).toBe('Emergency deny in force')
  })
})

describe('unpublished changes', () => {
  const withHashes = (deployed: string | undefined, current: string | undefined) =>
    input({
      binding: binding({
        lastDeployment: { verification: { ok: true }, configHash: deployed },
        currentConfigHash: current,
      }),
    })

  it('flags edits that were saved but not published, and says what to do', () => {
    const result = computeReadiness(withHashes('aaa', 'bbb'))
    expect(result.lamps.find((l) => l.id === 'config')).toMatchObject({
      state: 'attention',
      label: 'Unpublished changes',
    })
    expect(result.next.text).toMatch(/not enforced yet/)
  })

  it('stays quiet when the hashes match, or when the deployment predates hashing', () => {
    expect(labels(withHashes('aaa', 'aaa'))).not.toContain('Unpublished changes')
    expect(labels(withHashes(undefined, 'bbb'))).not.toContain('Unpublished changes')
  })

  it('still lets a run start, because a run uses what is published', () => {
    expect(canStartRun(withHashes('aaa', 'bbb'))).toBe(true)
  })
})

describe('canStartRun', () => {
  it('requires a verified, current, published repository and no emergency', () => {
    expect(canStartRun(input())).toBe(true)
    expect(canStartRun(input({ emergency: true }))).toBe(false)
    expect(canStartRun(input({ orgStale: true }))).toBe(false)
    expect(canStartRun(input({ compilerStale: true }))).toBe(false)
    expect(canStartRun(input({ skillDrift: ['x'] }))).toBe(false)
    expect(canStartRun(input({ binding: binding({ status: 'draft' }) }))).toBe(false)
    expect(
      canStartRun(input({ binding: binding({ lastDeployment: { verification: { ok: false } } }) })),
    ).toBe(false)
  })
})
