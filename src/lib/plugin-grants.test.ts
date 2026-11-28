import { describe, expect, it } from 'vitest'
import type { McpServerInfo, PluginInfo } from '../types'
import { allowPlugin, blockPlugin, pluginAccessOf, pluginAllowance } from './plugin-grants'

const plugin = (over: Partial<PluginInfo> = {}, mcp: string[] = ['plugin-atl-jira']): PluginInfo => ({
  id: 'atl@m', name: 'atl', marketplace: 'm', runtime: 'claude-code', version: null, description: null,
  source: 'user', enabled: true, installed: true,
  contents: { skills: ['triage'], agents: ['helper'], commands: [], hooks: ['PreToolUse'], mcpServers: mcp, apps: [] },
  ...over,
})
const server = (name: string, tools: McpServerInfo['tools']): McpServerInfo => ({
  name, readerId: name, type: 'local', enabled: true, tools, error: null,
})
const servers = [
  server('plugin-atl-jira', [
    { name: 'get', description: '', readOnly: true },
    { name: 'create', description: '', readOnly: false },
  ]),
]
const none = { mcpAccess: [], pluginAccess: [] }

describe('plugin grants', () => {
  it('loads a Claude plugin whole, with namespaced skills and agents, and its read-only tools', () => {
    const p = plugin()
    const allowance = pluginAllowance(p, servers, none)
    expect(allowance).toMatchObject({ canAllow: true, allowed: false, loadsWhole: true })
    const granted = allowPlugin(p, allowance, none)
    expect(granted.pluginAccess).toEqual([
      {
        id: 'atl@m', skills: ['atl:triage'], agents: ['atl:helper'],
        grantedTools: [{ server: 'plugin-atl-jira', tools: ['get'] }],
      },
    ])
    expect(granted.mcpAccess).toEqual([
      { server: 'plugin-atl-jira', tools: [{ name: 'get', write: false }], stages: ['research'] },
    ])
    expect(pluginAllowance(p, servers, granted).allowed).toBe(true)
    expect(blockPlugin(p, allowance, granted)).toEqual(none)
  })
  it('turning a plugin off keeps tools that were granted directly', () => {
    const p = plugin()
    const direct = {
      mcpAccess: [{ server: 'plugin-atl-jira', tools: [{ name: 'get', write: false }, { name: 'create', write: true }], stages: ['research', 'plan'] as never }],
      pluginAccess: [],
    }
    const on = allowPlugin(p, pluginAllowance(p, servers, direct), direct)
    expect(blockPlugin(p, pluginAllowance(p, servers, on), on)).toEqual(direct)
  })
  it('turning a Codex plugin off leaves every direct grant alone', () => {
    const p = plugin({ runtime: 'codex', id: 'gh@mk', name: 'gh' }, ['plugin-atl-jira'])
    const direct = { mcpAccess: [{ server: 'plugin-atl-jira', tools: [{ name: 'get', write: false }], stages: ['research'] as never }], pluginAccess: [] }
    const on = allowPlugin(p, pluginAllowance(p, servers, direct), direct)
    expect(blockPlugin(p, pluginAllowance(p, servers, on), on)).toEqual(direct)
  })
  it('allows a plugin that has no MCP server, because the whole plugin loads', () => {
    const p = plugin({}, [])
    expect(pluginAllowance(p, servers, none).canAllow).toBe(true)
    expect(allowPlugin(p, pluginAllowance(p, servers, none), none).pluginAccess).toHaveLength(1)
  })
  it('cannot allow a plugin that is not installed', () => {
    expect(pluginAllowance(plugin({ installed: false }), servers, none).canAllow).not.toBe(true)
  })
  it('loads a Codex plugin whole without granting its servers by name', () => {
    const p = plugin({ runtime: 'codex', id: 'gh@mk', name: 'gh' }, ['plugin-gh-jira'])
    const allowance = pluginAllowance(p, [server('plugin-gh-jira', [{ name: 'get', description: '', readOnly: true }])], none)
    expect(allowance.canAllow).toBe(true)
    const granted = allowPlugin(p, allowance, none)
    expect(granted.pluginAccess.map((entry) => entry.id)).toEqual(['gh@mk'])
    expect(granted.mcpAccess).toEqual([])
  })
  it('flags hosted servers whose tools cannot be listed', () => {
    const p = plugin({}, ['h'])
    expect(pluginAllowance(p, [server('h', [])], none).needsManual).toEqual(['h'])
    expect(pluginAccessOf(p).skills).toEqual(['atl:triage'])
  })
})
