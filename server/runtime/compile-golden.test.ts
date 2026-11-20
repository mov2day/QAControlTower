// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { Binding } from '../../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from '../catalog.js'
import { compilePluginPolicy } from '../policy.js'
import { compileConfig } from './opencode-compile.js'
import { canonicalJson, sha256 } from '../hash.js'

/**
 * Characterization of what OpenCode deployments are made of. These hashes were taken before compile.ts was
 * split into runtime-neutral and OpenCode-specific modules; a change here means deployed output changed.
 */
const base = (overrides: Partial<Binding> = {}): Binding => {
  const agents = cloneBuiltInAgents()
  agents.find((agent) => agent.id === 'reviewer')!.model = 'other/model'
  return {
    id: 'bnd_golden',
    repositoryName: 'demo',
    repositoryPath: '/tmp/demo',
    status: 'published',
    policyVersion: 3,
    defaultModel: 'prov/model',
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

const bindings: Record<string, Binding> = {
  default: base(),
  mcp: base({
    mcpAccess: [
      {
        server: 'docs',
        tools: [
          { name: 'search', write: false },
          { name: 'publish', write: true },
        ],
        stages: ['research', 'plan'],
      },
    ],
  } as Partial<Binding>),
  revoked: base({
    status: 'revoked',
    revokedSkills: [{ id: 'old-skill', reason: 'retired', at: '2026-01-01T00:00:00Z' }],
  } as Partial<Binding>),
}

const hashOf = (value: unknown) => sha256(canonicalJson(value))

const GOLDEN: Record<string, { config: string; policy: string }> = {
  default: {
    config: '308204a48327b2373060a283ca4461545e037af7a31318dd0b465a58df2b11c1',
    policy: '8145a19e81e97b3cad33090df7b57c1e76163bfb4977f85c5843f0d049681db9',
  },
  mcp: {
    config: '9831084c1d9cb788bc8290a7eba4a441326f51508e3fa60f15ba0c8449ccdb09',
    policy: 'c5aeecc577cf50e09aaf816326539eb0db1aa3c3481a3180068667cffd0fbd1b',
  },
  revoked: {
    config: '702958189344b14c19074d3341cf388ab7fb72b65b992accd0e6a7fcd0f318bd',
    policy: '8ed0bc61372e12871d493e383ad836acdca95813b7bac3bfa8d2b4e44f8c7f04',
  },
}

describe('OpenCode compiled output is unchanged', () => {
  it.each(Object.keys(bindings))('%s binding', (name) => {
    const binding = bindings[name]
    expect({
      config: hashOf(compileConfig(binding)),
      policy: hashOf(compilePluginPolicy(binding, 'http://127.0.0.1:9')),
    }).toEqual(GOLDEN[name])
  })
})
