import { describe, expect, it } from 'vitest'
import type { Binding, OrgPolicy } from '../src/types.js'
import { cloneBuiltInAgents } from './catalog.js'
import { compileConfig } from './runtime/opencode-compile.js'
import {
  applyBaseline,
  applyOrgPolicy,
  configHash,
  configSnapshot,
  hostAllowed,
  hostOfPattern,
  hostWithin,
  narrowForDeploy,
  orgPolicyHash,
  restorePublishedConfig,
} from './org-policy.js'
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

describe('hostWithin', () => {
  it('keeps a rule only when every host it could match is inside the org entry', () => {
    expect(hostWithin('docs.example.com', 'docs.example.com')).toBe(true)
    expect(hostWithin('docs.example.com', '*.example.com')).toBe(true)
    expect(hostWithin('*.docs.example.com', '*.example.com')).toBe(true)
    expect(hostWithin('*.example.com', '*.example.com')).toBe(true)
    expect(hostWithin('*.example.com', 'docs.example.com')).toBe(false)
    expect(hostWithin('example.com', '*.example.com')).toBe(false)
    expect(hostWithin('*', '*.example.com')).toBe(false)
    expect(hostWithin('evil.test', 'https://docs.example.com/page')).toBe(false)
  })

  it('narrows an agent allowlist on the parsed host, not on text inside the URL', () => {
    const b = binding()
    const reader = b.agents.find((a) => a.id === 'web-reader')!
    reader.authority.webfetch = {
      default: 'deny',
      allow: ['https://*.example.com/*', 'https://example.com/*', 'https://*/*', 'https://evil.test/x.example.com/*'],
      deny: [],
    }
    const narrowed = applyOrgPolicy(b, org({ allowedHosts: ['*.example.com'] }))
    expect(narrowed.agents.find((a) => a.id === 'web-reader')!.authority.webfetch.allow).toEqual([
      'https://*.example.com/*',
    ])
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

describe('repository baseline', () => {
  it('adds deny rules to every agent and leaves the binding alone when empty', () => {
    const b = binding()
    expect(applyBaseline(b)).toBe(b)
    b.baseline = {
      denyRead: ['**/customer-data/**'],
      denyEdit: ['migrations/**'],
      denyCommands: ['npm publish*'],
    }
    const narrowed = applyBaseline(b)
    for (const agent of narrowed.agents) {
      expect(agent.authority.read.deny).toContain('**/customer-data/**')
      expect(agent.authority.edit.deny).toContain('migrations/**')
      expect(agent.authority.bash.deny).toContain('npm publish*')
    }
    expect(b.agents[0].authority.edit.deny).not.toContain('migrations/**')
  })

  it('stacks under the organisation policy, so both apply and neither can be widened', () => {
    const b = binding()
    b.baseline = { denyRead: [], denyEdit: ['migrations/**'], denyCommands: [] }
    const narrowed = narrowForDeploy(b, org({ denyEdit: ['infra/**'] }))
    const deny = narrowed.agents.find((a) => a.id === 'implementer')!.authority.edit.deny
    expect(deny).toEqual(expect.arrayContaining(['migrations/**', 'infra/**']))
  })

  it('wins over an agent allow of the same path', () => {
    const b = binding()
    b.agents.find((a) => a.id === 'implementer')!.authority.edit.allow = ['migrations/**', 'src/**']
    b.baseline = { denyRead: [], denyEdit: ['migrations/**'], denyCommands: [] }
    const edit = (
      compileConfig(narrowForDeploy(b, null)).agent.implementer as {
        permission: { edit: Record<string, string> }
      }
    ).permission.edit
    expect(edit['migrations/**']).toBe('deny')
    expect(edit['src/**']).toBe('allow')
  })
})

describe('configHash', () => {
  it('is stable, and changes when an agent’s rules or the baseline change', () => {
    const b = binding()
    const before = configHash(b)
    expect(configHash(binding())).toBe(before)
    b.agents.find((a) => a.id === 'implementer')!.authority.edit.allow = ['tests/generated/**']
    const edited = configHash(b)
    expect(edited).not.toBe(before)
    b.baseline = { denyRead: [], denyEdit: ['x/**'], denyCommands: [] }
    expect(configHash(b)).not.toBe(edited)
  })

  it('ignores things that are not configuration, such as timestamps and status', () => {
    const b = binding()
    const before = configHash(b)
    b.status = 'draft'
    ;(b as { updatedAt?: string }).updatedAt = 'later'
    expect(configHash(b)).toBe(before)
  })

  it('changes when required guarantees are set, but not for an empty list', () => {
    const b = binding()
    const before = configHash(b)
    b.requiredGuarantees = []
    expect(configHash(b)).toBe(before)
    b.requiredGuarantees = ['G6', 'G3']
    const required = configHash(b)
    expect(required).not.toBe(before)
    b.requiredGuarantees = ['G3', 'G6']
    expect(configHash(b)).toBe(required)
  })
})

describe('published configuration', () => {
  it('restores every edited field, so the hash matches what was published again', () => {
    const b = binding()
    const published = structuredClone(configSnapshot(b))
    const before = configHash(b)
    b.agents.find((a) => a.id === 'implementer')!.authority.edit.allow = ['anything/**']
    b.baseline = { denyRead: ['secrets/**'], denyEdit: [], denyCommands: [] }
    b.budgets = { ...b.budgets, maxRunMinutes: 99 }
    b.defaultModel = 'other/model'
    b.requiredGuarantees = ['G3']
    expect(configHash(b)).not.toBe(before)
    restorePublishedConfig(b, published)
    expect(configHash(b)).toBe(before)
    expect(b.baseline).toBeUndefined()
    expect(b.requiredGuarantees).toBeUndefined()
  })

  it('does not alias the snapshot, and keeps a skill revoked since publishing off the restored agents', () => {
    const b = binding()
    b.agents[0].skills = ['kept', 'gone']
    const published = structuredClone(configSnapshot(b))
    b.revokedSkills = [{ id: 'gone', reason: 'unsafe', at: 'now' }] as Binding['revokedSkills']
    restorePublishedConfig(b, published)
    expect(b.agents[0].skills).toEqual(['kept'])
    expect(b.revokedSkills.map((entry) => entry.id)).toEqual(['gone'])
    b.agents[0].skills.push('later')
    expect(published.agents[0].skills).toEqual(['kept', 'gone'])
  })
})
