// @vitest-environment node
import { describe, expect, it } from 'vitest'
describe('setup helper', () => {
  it('is delegable by the orchestrator, listed as a helper, and outside the pipeline', async () => {
    const { cloneBuiltInAgents, DEFAULT_PIPELINE, SETUP_ID } = await import('./catalog.js')
    const { compilePluginPolicy, effectiveBinding } = await import('./policy.js')
    const binding = {
      id: 'b', repositoryName: 'd', repositoryPath: '/tmp/d', status: 'published', policyVersion: 1,
      defaultModel: null, agents: cloneBuiltInAgents(), pipeline: structuredClone(DEFAULT_PIPELINE),
      budgets: { maxRunMinutes: 10, maxRepairAttempts: 2, maxReviewRounds: 2 },
      reviewPolicy: { assertionChanges: true, sensitivePaths: [] }, revokedSkills: [],
    } as never
    const orchestrator = effectiveBinding(binding).agents.find((agent) => agent.id === 'orchestrator')!
    expect(orchestrator.authority.delegation.allowedAgents).toContain(SETUP_ID)
    const policy = compilePluginPolicy(binding, 'http://127.0.0.1:1')
    expect(policy.pipeline.helpers).toEqual([SETUP_ID])
    expect(policy.pipeline.gates.map((gate) => gate.agentId)).not.toContain(SETUP_ID)
    expect(policy.agents[SETUP_ID].bash.allow).toContain('npm ci*')
  })
})
