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
    config: '6beb1911bb74382799a35b4a8cc16176e0380af5d0687d9f1dc6e944f793eba5',
    policy: '5178adc55b28d1000a9b18d9cc28d2dfd81baccf07801ee841bacd366fbc7613',
  },
  mcp: {
    config: 'c1d953cf02417458df595718ea87727230f92b5870117613229ab562ee824f7f',
    policy: '3c6340856c77c989b01e2764a19af135ed18bc13dee483ee06984504cd0beedb',
  },
  revoked: {
    config: '0b6eea3b9e80ea062a1e255fceb73934e0ddd88adf8b90c843b7f7142740dfd8',
    policy: 'dfa5060bc0ee95d4695b483f248fd624ca0da6a68a6578a4f1c99e9a55fe1aa1',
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
