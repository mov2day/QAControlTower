import { describe, expect, it } from 'vitest'
import type { Binding } from '../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from './catalog.js'
import { copySharedConfig, coverageFor, sharedHash } from './runtime-sync.js'

const binding = (runtime: Binding['runtime'], over: Partial<Binding> = {}): Binding =>
  ({
    id: `b_${runtime}`, repositoryName: 'r', repositoryPath: '/r', runtime, status: 'draft', policyVersion: 0,
    defaultModel: null, agents: cloneBuiltInAgents(), pipeline: structuredClone(DEFAULT_PIPELINE),
    budgets: { maxRunMinutes: 10, maxRepairAttempts: 2, maxReviewRounds: 1 }, reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
    revokedSkills: [], requiredGuarantees: ['G6'], createdAt: '', updatedAt: '', publishedAt: null, revocation: null, lastDeployment: null,
    ...over,
  }) as unknown as Binding

describe('shared workflow across runtimes', () => {
  it('ignores models and runtime-specific grants when comparing', () => {
    const a = binding('claude-code')
    const b = binding('codex')
    b.agents[0].model = 'gpt-x'
    b.mcpAccess = [{ server: 's', tools: [], stages: ['research'] }]
    expect(sharedHash(a)).toBe(sharedHash(b))
    b.budgets.maxRepairAttempts = 5
    expect(sharedHash(a)).not.toBe(sharedHash(b))
  })

  it('copies the workflow onto a sibling and keeps that sibling’s own models and grants', () => {
    const source = binding('claude-code')
    source.budgets.maxRepairAttempts = 4
    source.commandOutputFolders = ['test-results']
    source.agents[0].model = 'claude-model'
    const target = binding('codex', { mcpAccess: [{ server: 's', tools: [], stages: ['research'] }] })
    target.agents[0].model = 'codex-model'
    copySharedConfig(source, target)
    expect(target.budgets.maxRepairAttempts).toBe(4)
    expect(target.commandOutputFolders).toEqual(['test-results'])
    expect(target.agents[0].model).toBe('codex-model')
    expect(target.mcpAccess).toHaveLength(1)
    expect(sharedHash(target)).toBe(sharedHash(source))
  })
})

describe('coverageFor', () => {
  it('has one row per runtime, flags a missing binding and drift', () => {
    const source = binding('claude-code')
    const drifted = binding('codex')
    drifted.budgets.maxRepairAttempts = 9
    const rows = coverageFor([source, drifted], source)
    expect(rows.map((row) => row.runtime)).toEqual(['opencode', 'claude-code', 'codex'])
    expect(rows.find((row) => row.runtime === 'opencode')).toMatchObject({ bindingId: null, inSync: null })
    expect(rows.find((row) => row.runtime === 'claude-code')).toMatchObject({ bindingId: source.id, inSync: true })
    expect(rows.find((row) => row.runtime === 'codex')).toMatchObject({ bindingId: drifted.id, inSync: false })
  })

  it('lists required guarantees by launch path and which need a Tower-driven run', () => {
    const source = binding('codex', { requiredGuarantees: ['G5', 'G6'] })
    const codex = coverageFor([source], source).find((row) => row.runtime === 'codex')!
    expect(codex.guarantees.map((g) => g.guarantee)).toEqual(['G5', 'G6'])
    for (const g of codex.guarantees) {
      expect(['verified', 'configured', 'proposed', 'not-available']).toContain(g.tower)
    }
    expect(codex.needsTowerRun.every((id) => ['G5', 'G6'].includes(id))).toBe(true)
  })
})
