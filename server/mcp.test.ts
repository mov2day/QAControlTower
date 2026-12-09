import { describe, expect, it } from 'vitest'
import type { Binding } from '../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from './catalog.js'
import { compilePluginPolicy, effectiveBinding, mcpToolKeys } from './policy.js'
import { compileConfig, validateCompiledConfig } from './runtime/opencode-compile.js'
import { mcpReaderId, mcpToolKey } from './mcp.js'

const binding = (overrides: Partial<Binding> = {}): Binding => ({
  id: 'bnd_mcp',
  repositoryName: 'demo',
  repositoryPath: 'C:\\GitHub\\demo',
  status: 'draft',
  policyVersion: 1,
  defaultModel: 'github-copilot/gpt-5.4-mini',
  agents: cloneBuiltInAgents(),
  pipeline: structuredClone(DEFAULT_PIPELINE),
  budgets: { maxRunMinutes: 10, maxRepairAttempts: 2, maxReviewRounds: 2 },
  reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
  revokedSkills: [],
  mcpAccess: [
    {
      server: 'ariaAndroidQa',
      tools: [
        { name: 'analyze_android_compose_repo', write: false },
        { name: 'create_ticket', write: true },
      ],
      stages: ['research', 'plan'],
    },
  ],
  createdAt: '',
  updatedAt: '',
  publishedAt: null,
  revocation: null,
  lastDeployment: null,
  ...overrides,
})

type Block = Record<string, unknown>
const permissionOf = (config: ReturnType<typeof compileConfig>, id: string) =>
  (config.agent[id] as { permission: Block }).permission

describe('MCP naming', () => {
  it('matches the tool ids OpenCode produced in the spike', () => {
    expect(mcpToolKey('ariaAndroidQa', 'analyze_android_compose_repo')).toBe(
      'ariaAndroidQa_analyze_android_compose_repo',
    )
  })

  it('derives a valid agent id for the reader', () => {
    expect(mcpReaderId('ariaAndroidQa')).toBe('mcp-aria-android-qa')
    expect(mcpReaderId('atlassian-mcp-server')).toBe('mcp-atlassian-mcp-server')
  })
})

describe('MCP readers', () => {
  it('grants MCP tools only to the reader, after the catch-all deny', () => {
    const config = compileConfig(binding())
    const reader = permissionOf(config, 'mcp-aria-android-qa')
    expect(Object.keys(reader)[0]).toBe('*')
    expect(reader['ariaAndroidQa_analyze_android_compose_repo']).toBe('allow')
    expect(reader['ariaAndroidQa_create_ticket']).toBe('allow')
    for (const key of ['read', 'glob', 'edit', 'bash', 'webfetch', 'task']) expect(reader[key]).toBe('deny')
    for (const id of ['research', 'planner', 'implementer', 'reviewer', 'web-reader']) {
      expect(permissionOf(config, id)).not.toHaveProperty('ariaAndroidQa_analyze_android_compose_repo')
    }
  })

  it('lets only granted stages delegate to the reader', () => {
    const config = compileConfig(binding())
    expect(permissionOf(config, 'research').task).toEqual({
      '*': 'deny',
      'web-reader': 'allow',
      'mcp-aria-android-qa': 'allow',
    })
    expect(permissionOf(config, 'planner').task).toEqual({ '*': 'deny', 'mcp-aria-android-qa': 'allow' })
    expect(permissionOf(config, 'implementer').task).toBe('deny')
  })

  it('rebuilds reader tools and delegation from current grants when agent records contain stale capabilities', () => {
    const source = binding()
    const writer = source.agents.find((agent) => agent.id === 'implementer')!
    writer.mcpTools = ['old_write']
    writer.pluginSkills = ['old:skill']
    writer.authority.delegation = { enabled: true, allowedAgents: ['mcp-aria-android-qa'], maxDepth: 1 }
    const policy = compilePluginPolicy(source, 'http://t')
    expect(policy.agents.implementer.mcpTools).toEqual([])
    expect(policy.agents.implementer.skills).not.toContain('old:skill')
    expect(policy.agents.implementer.delegation.allowedAgents).toEqual([])
    expect(policy.agents.research.delegation.allowedAgents).toContain('mcp-aria-android-qa')
  })

  it('tells a stage agent which readers it can use', () => {
    const planner = compileConfig(binding()).agent.planner as { prompt: string }
    expect(planner.prompt).toContain('- mcp-aria-android-qa:')
  })

  it('validates with the granted MCP keys and rejects stray ones', () => {
    const config = compileConfig(binding())
    expect(validateCompiledConfig(config, mcpToolKeys(binding()))).toEqual([])
    expect(validateCompiledConfig(config).join()).toMatch(
      /unknown permission key "ariaAndroidQa_create_ticket"/,
    )
  })

  it('lists write tools for the plugin and adds no reader without grants', () => {
    expect(compilePluginPolicy(binding(), 'http://t').mcpWriteTools).toEqual(['ariaAndroidQa_create_ticket'])
    const bare = binding({ mcpAccess: [] })
    expect(effectiveBinding(bare).agents.some((agent) => agent.role === 'mcp-reader')).toBe(false)
    expect(Object.keys(compileConfig(bare).agent)).not.toContain('mcp-aria-android-qa')
  })
})
