import { describe, expect, it } from 'vitest'
import type { Binding, OrgPolicy } from '../src/types.js'
import { cloneBuiltInAgents } from './catalog.js'
import { compileConfig } from './compile.js'
import { applyOrgPolicy, hostAllowed, hostOfPattern, orgPolicyHash } from './org-policy.js'
import { DEFAULT_PIPELINE } from './catalog.js'

const org = (overrides: Partial<OrgPolicy> = {}): OrgPolicy => ({
  denyRead: [],
  denyEdit: [],
  denyCommands: [],
  allowedHosts: [],
  ...overrides,
})

const binding = (): Binding =>
  ({
    id: 'b',
    status: 'published',
    repositoryPath: '/r',
    agents: cloneBuiltInAgents(),
    pipeline: structuredClone(DEFAULT_PIPELINE),
    defaultModel: 'p/m',
    budgets: { maxRunMinutes: 5, maxRepairAttempts: 1 },
    reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
    revokedSkills: [],
  }) as unknown as Binding

describe('hosts', () => {
  it('extracts the host from URL patterns', () => {
    expect(hostOfPattern('https://Docs.Example.com/*')).toBe('docs.example.com')
    expect(hostOfPattern('http://localhost:3000/api')).toBe('localhost')
    expect(hostOfPattern('example.com/page')).toBe('example.com')
    expect(hostOfPattern('*')).toBe('*')
  })

  it('matches exact hosts and *.domain wildcards, never partial look-alikes', () => {
    const allowed = ['staging.example.test', '*.docs.example.com']
    expect(hostAllowed('staging.example.test', allowed)).toBe(true)
    expect(hostAllowed('a.docs.example.com', allowed)).toBe(true)
    expect(hostAllowed('docs.example.com', allowed)).toBe(false)
    expect(hostAllowed('evilstaging.example.test', allowed)).toBe(false)
    expect(hostAllowed('staging.example.test.evil.com', allowed)).toBe(false)
    expect(hostAllowed('*', allowed)).toBe(false)
  })
})

describe('applyOrgPolicy', () => {
  it('changes nothing when the org has no policy', () => {
    const b = binding()
    expect(applyOrgPolicy(b, null)).toBe(b)
    expect(applyOrgPolicy(b, org())).toBe(b)
  })

  it('adds org denials to every agent without mutating the stored binding', () => {
    const b = binding()
    const before = structuredClone(b)
    const narrowed = applyOrgPolicy(
      b,
      org({ denyEdit: ['infra/**'], denyRead: ['**/secrets/**'], denyCommands: ['git push*'] }),
    )
    for (const agent of narrowed.agents) {
      expect(agent.authority.edit.deny).toContain('infra/**')
      expect(agent.authority.read.deny).toContain('**/secrets/**')
      expect(agent.authority.bash.deny).toContain('git push*')
    }
    expect(b).toEqual(before)
  })

  it('wins over a repository allow: the deny is compiled after it', () => {
    const b = binding()
    b.agents.find((a) => a.id === 'implementer')!.authority.edit.allow = ['infra/**', 'tests/**']
    const config = compileConfig(applyOrgPolicy(b, org({ denyEdit: ['infra/**'] })))
    const edit = (config.agent.implementer as { permission: { edit: Record<string, string> } }).permission
      .edit
    const keys = Object.keys(edit)
    expect(edit['infra/**']).toBe('deny')
    expect(edit['tests/**']).toBe('allow')
    expect(keys.indexOf('infra/**')).toBeGreaterThan(keys.indexOf('tests/**'))
  })

  it('cuts an unrestricted web agent down to the org hosts, and websearch with it', () => {
    const b = binding()
    const web = b.agents.find((a) => a.id === 'web-reader')!
    expect(web.authority.webfetch.default).toBe('allow')
    const narrowed = applyOrgPolicy(b, org({ allowedHosts: ['Staging.Example.test'] }))
    const reader = narrowed.agents.find((a) => a.id === 'web-reader')!
    expect(reader.authority.webfetch).toEqual({
      default: 'deny',
      allow: ['https://staging.example.test/*'],
      deny: [],
    })
    expect(
      (compileConfig(narrowed).agent['web-reader'] as { permission: { websearch: string } }).permission
        .websearch,
    ).toBe('deny')
  })

  it('keeps only the allowlisted entries an agent already had', () => {
    const b = binding()
    const agent = b.agents.find((a) => a.id === 'implementer')!
    agent.authority.webfetch = {
      default: 'deny',
      allow: ['https://staging.example.test/*', 'https://evil.test/*', 'https://*/*'],
      deny: [],
    }
    const narrowed = applyOrgPolicy(b, org({ allowedHosts: ['staging.example.test'] }))
    expect(narrowed.agents.find((a) => a.id === 'implementer')!.authority.webfetch.allow).toEqual([
      'https://staging.example.test/*',
    ])
  })

  it('leaves agents with no web access without any', () => {
    const narrowed = applyOrgPolicy(binding(), org({ allowedHosts: ['staging.example.test'] }))
    const executer = narrowed.agents.find((a) => a.id === 'executer')!
    expect(executer.authority.webfetch.allow).toEqual([])
    expect(executer.authority.webfetch.default).toBe('deny')
  })
})

describe('deny ordering', () => {
  it('keeps a pattern that is both allowed and denied ahead of later overlapping allows', () => {
    const b = binding()
    b.agents.find((a) => a.id === 'implementer')!.authority.edit.allow = ['infra/**', 'infra/ok/**']
    const edit = (
      compileConfig(applyOrgPolicy(b, org({ denyEdit: ['infra/**'] }))).agent.implementer as {
        permission: { edit: Record<string, string> }
      }
    ).permission.edit
    const order = Object.keys(edit)
    expect(edit['infra/**']).toBe('deny')
    // Last match wins, so infra/** must come after infra/ok/** or infra/ok/x would be writable.
    expect(order.indexOf('infra/**')).toBeGreaterThan(order.indexOf('infra/ok/**'))
  })
})

describe('orgPolicyHash', () => {
  it('is empty for no policy, stable for equal content, and changes with it', () => {
    expect(orgPolicyHash(null)).toBe('')
    expect(orgPolicyHash(org())).toBe('')
    const a = orgPolicyHash(org({ denyEdit: ['x'] }))
    expect(a).toMatch(/^[0-9a-f]{16}$/)
    expect(orgPolicyHash({ ...org({ denyEdit: ['x'] }), updatedBy: 'someone', updatedAt: 'now' })).toBe(a)
    expect(orgPolicyHash(org({ denyEdit: ['y'] }))).not.toBe(a)
  })
})
