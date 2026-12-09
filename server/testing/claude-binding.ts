import type { Binding } from '../../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from '../catalog.js'

/** A built-in binding on full Claude model ids, for Claude Code driver tests. */
export function claudeBinding(repositoryPath: string, overrides: Partial<Binding> = {}): Binding {
  const agents = cloneBuiltInAgents()
  agents.find((agent) => agent.id === 'reviewer')!.model = 'claude-haiku-5-5'
  return {
    id: 'bnd_claude',
    repositoryName: 'demo',
    repositoryPath,
    status: 'published',
    runtime: 'claude-code',
    policyVersion: 1,
    defaultModel: 'claude-sonnet-5-5',
    agents,
    pipeline: structuredClone(DEFAULT_PIPELINE),
    budgets: { maxRunMinutes: 10, maxRepairAttempts: 2, maxReviewRounds: 2 },
    reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
    revokedSkills: [],
    createdAt: '',
    updatedAt: '',
    publishedAt: null,
    revocation: null,
    lastDeployment: null,
    ...overrides,
  }
}
