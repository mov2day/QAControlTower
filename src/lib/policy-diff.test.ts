import { describe, expect, it } from 'vitest'
import type { AgentConfig, Binding, PublishedConfig } from '../types'
import { changesBySection, currentConfig, diffPolicy } from './policy-diff'

const rules = (allow: string[] = [], deny: string[] = []) => ({ default: 'deny' as const, allow, deny })
const agent = (id: string, overrides: Partial<AgentConfig> = {}): AgentConfig =>
  ({
    id,
    name: id[0].toUpperCase() + id.slice(1),
    model: null,
    prompt: 'Do the work.',
    skills: [],
    authority: {
      read: rules(),
      edit: rules(),
      bash: rules(),
      webfetch: rules(),
      delegation: { enabled: false, allowedAgents: [] },
      externalDirectories: [],
    },
    ...overrides,
  }) as AgentConfig

const binding = (): Binding =>
  ({
    id: 'b',
    agents: [agent('implementer'), agent('executer')],
    pipeline: [
      { stage: 'implement', agentId: 'implementer', enabled: true, review: 'blocking', autoReview: true },
      { stage: 'execute', agentId: 'executer', enabled: true, review: 'off' },
    ],
    budgets: { maxRunMinutes: 30, maxRepairAttempts: 2 },
    reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
    revokedSkills: [],
    defaultModel: 'p/work',
  }) as unknown as Binding

const published = (): PublishedConfig => structuredClone(currentConfig(binding()))

describe('diffPolicy', () => {
  it('finds nothing between a binding and its own configuration', () => {
    expect(diffPolicy(published(), binding())).toEqual([])
  })

  it('names a new deny rule and a changed budget under the sections that edit them', () => {
    const b = binding()
    b.baseline = { denyRead: ['**/customer-data/**'], denyEdit: [], denyCommands: [] }
    b.budgets = { ...b.budgets, maxRunMinutes: 45 }
    const changes = diffPolicy(published(), b)
    expect(changes).toEqual([
      { section: 'access', label: 'Never readable', detail: 'added **/customer-data/**' },
      { section: 'pipeline', label: 'Budget (minutes)', detail: '30 to 45' },
    ])
    expect(changesBySection(changes)).toEqual({ access: 1, pipeline: 1 })
  })

  it('describes what changed on an agent without printing its instruction', () => {
    const b = binding()
    b.agents[0] = agent('implementer', {
      model: 'p/other',
      skills: ['playwright'],
      prompt: 'Something else entirely.',
      authority: { ...agent('implementer').authority, edit: rules(['tests/**']) },
    })
    expect(diffPolicy(published(), b)).toEqual([
      { section: 'agents', label: 'Implementer: model', detail: 'default to p/other' },
      { section: 'agents', label: 'Implementer: skills', detail: 'added playwright' },
      { section: 'agents', label: 'Implementer: edit rules', detail: 'allow: added tests/**' },
      { section: 'agents', label: 'Implementer: instruction', detail: 'edited' },
    ])
  })

  it('treats a missing auto review flag as on, and reports gates, review triggers and revocations', () => {
    const b = binding()
    b.pipeline[1] = { ...b.pipeline[1], autoReview: true, review: 'blocking' }
    b.pipeline[0] = { ...b.pipeline[0], enabled: false }
    b.reviewPolicy = { assertionChanges: false, sensitivePaths: ['src/checkout/**'] }
    b.revokedSkills = [{ id: 'risky', reason: 'unsafe', at: 'now' }]
    b.offline = { mode: 'grace', ttlMinutes: 60, graceMinutes: 10 }
    expect(diffPolicy(published(), b)).toEqual([
      { section: 'pipeline', label: 'Stage implement', detail: 'disabled' },
      { section: 'pipeline', label: 'Stage execute', detail: 'human review off to blocking' },
      { section: 'pipeline', label: 'Review when a test assertion changes', detail: 'turned off' },
      { section: 'pipeline', label: 'Sensitive paths', detail: 'added src/checkout/**' },
      { section: 'skills', label: 'Revoked skills', detail: 'revoked risky' },
      { section: 'runtime', label: 'Offline behaviour', detail: 'none to grace' },
    ])
  })
})
