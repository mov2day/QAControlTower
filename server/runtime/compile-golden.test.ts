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
    config: '8149a7dd7252258e9c01bccd1bd9fadb43991e7a2e4d07b92873d23b5fe9c89e',
    policy: 'cdede0d7ef330da549d743a03c8ed03b9d2fd0aa164b192cec8c699ae015b6c7',
  },
  mcp: {
    config: '0398a3e3c9ca48d0df209076c19807e1c8d3b8e0f9c06c8426ef304c84527169',
    policy: '3b483a6738b1273d4cac901e8e76776deb53a7a17e6af3c810e7b24a8768e4c0',
  },
  revoked: {
    config: '771a6d98ffa49f0e1e3ba3efc4e40b1c5cf69f44382d09bf5b2288c654029731',
    policy: '1f99704cc3106b6e50bae3a1d50b0b4f6c4973fca34cf4c6adc426abc3dce7b0',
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
