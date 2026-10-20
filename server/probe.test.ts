import { describe, expect, it } from 'vitest'
import type { Binding, OrgPolicy } from '../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from './catalog.js'
import { probePolicy, resolvePermission, type ProbeContext } from './probe.js'
import { applyTemplate, TEMPLATES } from './templates.js'

const profile = (): Binding => {
  const base = {
    id: 'b',
    status: 'published',
    repositoryPath: '/repo/shop',
    agents: cloneBuiltInAgents(),
    pipeline: structuredClone(DEFAULT_PIPELINE),
    defaultModel: 'p/m',
    budgets: { maxRunMinutes: 5, maxRepairAttempts: 1 },
    reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
    revokedSkills: [],
  } as unknown as Binding
  const result = applyTemplate(base, TEMPLATES[0].id, TEMPLATES[0].defaults)
  base.agents = result.agents
  base.agents.find((a) => a.id === 'implementer')!.skills = [
    'playwright-generation',
    'checkout-domain',
    'test-evidence',
  ]
  return base
}

const context = (overrides: Partial<ProbeContext> = {}): ProbeContext => ({
  binding: profile(),
  org: null,
  emergencyDeny: null,
  towerUrl: 'http://x',
  ...overrides,
})

const probe = (tool: string, target: string, agentId = 'implementer', ctx = context()) =>
  probePolicy(ctx, { agentId, tool, target })

describe('policy dry-run: the runbook scenarios', () => {
  it('allows a generated test and denies the source file, recording which rule decided', () => {
    expect(probe('write', 'tests/generated/cart-remove-item.spec.ts')).toMatchObject({
      allowed: true,
      layer: 'allowed',
    })
    const denied = probe('write', 'src/cart/pricing.ts')
    expect(denied).toMatchObject({ allowed: false, target: 'src/cart/pricing.ts' })
    expect(['opencode', 'plugin']).toContain(denied.layer)
  })

  it('denies a skill outside the profile and allows the three selected', () => {
    expect(probe('skill', 'release-management')).toMatchObject({ allowed: false })
    expect(probe('skill', 'playwright-generation')).toMatchObject({ allowed: true })
    expect(probe('skill', 'checkout-domain')).toMatchObject({ allowed: true })
  })

  it('denies git push and any unlisted command, but allows the one approved command', () => {
    expect(probe('bash', 'git push origin main', 'executer')).toMatchObject({ allowed: false })
    expect(probe('bash', 'curl https://prod.example.com', 'executer')).toMatchObject({ allowed: false })
    expect(probe('bash', 'npm run test:e2e -- cart-remove-item', 'executer')).toMatchObject({ allowed: true })
    expect(probe('bash', 'npm run test:e2e -- cart-remove-item')).toMatchObject({ allowed: false })
  })

  it('allows only the staging host, and only for the web reader', () => {
    expect(probe('webfetch', 'https://staging.example.test/cart', 'web-reader')).toMatchObject({
      allowed: true,
    })
    expect(probe('webfetch', 'https://production.example.com/', 'web-reader')).toMatchObject({
      allowed: false,
    })
    expect(probe('webfetch', 'https://staging.example.test/cart', 'implementer')).toMatchObject({
      allowed: false,
    })
  })

  it('refuses writes outside the repository and delegation to an unlisted agent', () => {
    expect(probe('write', '/etc/passwd')).toMatchObject({ allowed: false })
    expect(probe('task', 'implementer', 'implementer')).toMatchObject({ allowed: false })
  })
})

describe('policy dry-run: overrides', () => {
  it('lets the organisation policy override what the repository allows', () => {
    const org: OrgPolicy = {
      denyRead: [],
      denyEdit: ['tests/generated/**'],
      denyCommands: [],
      allowedHosts: [],
    }
    expect(probe('write', 'tests/generated/a.spec.ts', 'implementer', context({ org }))).toMatchObject({
      allowed: false,
    })
  })

  it('reports an emergency deny and a revoked binding above everything else', () => {
    expect(
      probe('read', 'src/a.js', 'research', context({ emergencyDeny: { reason: 'incident' } })),
    ).toMatchObject({
      allowed: false,
      layer: 'organisation',
      ruleId: 'ORG-DENY',
    })
    const revoked = profile()
    revoked.status = 'revoked'
    expect(probe('read', 'src/a.js', 'research', context({ binding: revoked }))).toMatchObject({
      layer: 'binding',
    })
  })

  it('never leaks a hard-denied read, whatever the agent', () => {
    expect(probe('read', '.env', 'research')).toMatchObject({ allowed: false })
    expect(probe('read', 'config/server.pem', 'research')).toMatchObject({ allowed: false })
  })

  it('rejects an unknown agent', () => {
    expect(() => probe('read', 'a', 'nobody')).toThrow(/Unknown agent/)
  })
})

describe('resolvePermission', () => {
  it('uses last-match-wins over a pattern map', () => {
    expect(
      resolvePermission({ '*': 'deny', 'tests/**': 'allow', 'tests/secret/**': 'deny' }, 'tests/a.ts'),
    ).toBe('allow')
    expect(
      resolvePermission({ '*': 'deny', 'tests/**': 'allow', 'tests/secret/**': 'deny' }, 'tests/secret/a.ts'),
    ).toBe('deny')
    expect(resolvePermission('allow', 'x')).toBe('allow')
    expect(resolvePermission(undefined, 'x')).toBe('deny')
  })
})
