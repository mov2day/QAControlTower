// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { Binding } from '../../../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from '../../catalog.js'
import { compilePluginPolicy } from '../../policy.js'
import { compileClaudeCode } from './compile.js'
import { launchPlan } from './launch-plan.js'

const binding = (extra: Partial<Binding> = {}): Binding =>
  ({
    id: 'b', repositoryPath: '/r', runtime: 'claude-code', status: 'active', policyVersion: 1,
    agents: cloneBuiltInAgents(), pipeline: DEFAULT_PIPELINE.map((gate) => ({ ...gate })),
    budgets: {}, reviewPolicy: {}, revokedSkills: [], defaultModel: 'claude-sonnet-5-5',
    ...extra,
  }) as unknown as Binding

const access = [{ id: 'atl@m', skills: ['atl:triage'], agents: ['atl:helper'] }]

describe('allowed plugins in a Claude Code binding', () => {
  it('lets agents call the plugin’s skills and delegate to its agents, in the policy and the CLI settings', () => {
    const policy = compilePluginPolicy(binding({ pluginAccess: access }), 'http://x')
    const research = policy.agents.research
    expect(research.skills).toContain('atl:triage')
    expect(Object.values(policy.agents).some((a) => a.delegation.enabled && a.delegation.allowedAgents.includes('atl:helper'))).toBe(true)
    const config = compileClaudeCode(binding({ pluginAccess: access }))
    expect(config.agents.research.tools).toContain('Skill')
    expect(config.agents.research.skills).not.toContain('atl:triage')
    expect(config.settings.permissions.allow).toContain('Skill')
  })
  it('changes nothing without allowed plugins, or for another runtime', () => {
    expect(compilePluginPolicy(binding(), 'http://x')).toEqual(compilePluginPolicy(binding({ pluginAccess: [] }), 'http://x'))
    const other = compilePluginPolicy(binding({ runtime: 'opencode', pluginAccess: access }), 'http://x')
    expect(other.agents.research.skills).not.toContain('atl:triage')
  })
  it('passes each allowed plugin to claude with --plugin-dir', () => {
    const plan = launchPlan({
      binding: binding({ pluginAccess: access }), agentId: 'research', baseEnv: {}, socketPath: '/s', sessionId: 'x',
      resume: false, commandRunner: true, pluginDirs: ['/p/atl'],
    })
    if ('refused' in plan) throw new Error(plan.refused)
    const at = plan.args.indexOf('--plugin-dir')
    expect(plan.args.slice(at, at + 2)).toEqual(['--plugin-dir', '/p/atl'])
  })
})

describe('a plugin limited to named stages', () => {
  const limited = [{ id: 'atl@m', skills: ['atl:triage'], agents: ['atl:helper'], stages: ['research' as const] }]
  it('gives its skills only to the agents of those stages', () => {
    const policy = compilePluginPolicy(binding({ pluginAccess: limited }), 'http://x')
    expect(policy.agents.research.skills).toContain('atl:triage')
    expect(policy.agents.implementer.skills).not.toContain('atl:triage')
    expect(policy.agents.orchestrator.skills).not.toContain('atl:triage')
  })
  it('is loaded by the Claude launch only for those stages', async () => {
    const { allowedPluginDirs } = await import('./plugins.js')
    const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const home = await mkdtemp(join(tmpdir(), 'pl-'))
    const root = join(home, 'plug')
    await mkdir(join(root, '.claude-plugin'), { recursive: true })
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), '{}')
    await mkdir(join(home, 'plugins'), { recursive: true })
    await writeFile(
      join(home, 'plugins', 'installed_plugins.json'),
      JSON.stringify({ plugins: { 'atl@m': [{ installPath: root }] } }),
    )
    const b = binding({ pluginAccess: limited })
    const where = { home, configDir: home, managedDir: null }
    expect(await allowedPluginDirs(b, '/r', where, 'research')).toEqual([root])
    expect(await allowedPluginDirs(b, '/r', where, 'implementer')).toEqual([])
    expect(await allowedPluginDirs(b, '/r', where)).toEqual([root])
  })
})

describe('account connectors in a Claude Code launch', () => {
  const plan = (mcpAccess: Binding['mcpAccess']) => {
    const result = launchPlan({
      binding: binding({ mcpAccess }), agentId: 'research', baseEnv: {}, socketPath: '/s', sessionId: 'x',
      resume: false, commandRunner: true,
    })
    if ('refused' in result) throw new Error(result.refused)
    return result.args
  }
  it('keeps the strict MCP filter unless an account connector is granted', () => {
    expect(plan([])).toContain('--strict-mcp-config')
    expect(plan([{ server: 'claude_ai_Atlassian_MCP', tools: [{ name: 'getJiraIssue', write: false }], stages: ['research'] }])).not.toContain('--strict-mcp-config')
    expect(plan([{ server: 'other', tools: [{ name: 't', write: false }], stages: ['research'] }])).toContain('--strict-mcp-config')
  })
})

describe('MCP calls in a launch that includes account connectors', () => {
  it('refuses every connector tool that is not granted, for every agent, and allows a granted one only to its reader', async () => {
    // @ts-expect-error the policy evaluator is plain JavaScript, shared with the in-repo plugin
    const { evaluateToolCall } = await import('../../assets/control-tower/core.js')
    const policy = compilePluginPolicy(
      binding({
        mcpAccess: [
          { server: 'claude_ai_Atlassian_MCP', tools: [{ name: 'getJiraIssue', write: false }], stages: ['research'] },
        ],
      }),
      'http://x',
    )
    const ask = (agent: string, tool: string) =>
      evaluateToolCall(policy, policy.agents[agent] ?? policy.floor, '/r', tool, {}).allowed
    const reader = Object.keys(policy.agents).find((id) => policy.agents[id].role === 'mcp-reader')!
    expect(ask(reader, 'claude_ai_Atlassian_MCP_getJiraIssue')).toBe(true)
    expect(ask(reader, 'claude_ai_Atlassian_MCP_createJiraIssue')).toBe(false)
    expect(ask(reader, 'claude_ai_Gmail_send_email')).toBe(false)
    expect(ask('research', 'claude_ai_Atlassian_MCP_getJiraIssue')).toBe(false)
    expect(ask('unknown-agent', 'claude_ai_Atlassian_MCP_getJiraIssue')).toBe(false)
  })
})
