import type { McpAccess, McpServerInfo, PluginAccess, PluginInfo } from '../types'
import { emptyEntry, grantAll } from './mcp-grants'

export interface Grants {
  mcpAccess: McpAccess[]
  pluginAccess: PluginAccess[]
}

export interface PluginAllowance {
  /** Can it be allowed at all, and if not, why. */
  canAllow: true | string
  allowed: boolean
  /** The plugin's MCP servers the runtime offers to a Tower run. */
  servers: McpServerInfo[]
  /** Servers whose tools cannot be listed (hosted ones), granted by naming tools in the MCP list. */
  needsManual: string[]
  /** Whether the whole plugin (skills, agents, hooks, commands) loads, or only its MCP servers. */
  loadsWhole: boolean
}

/** Claude Code names a plugin's skills, agents and commands `plugin:name`. */
export const pluginAccessOf = (plugin: PluginInfo): PluginAccess => ({
  id: plugin.id,
  skills: plugin.contents.skills.map((skill) => `${plugin.name}:${skill}`),
  agents: plugin.contents.agents.map((agent) => `${plugin.name}:${agent}`),
  ...(plugin.version ? { version: plugin.version } : {}),
  ...(plugin.contentHash ? { contentHash: plugin.contentHash } : {}),
})

export function pluginAllowance(
  plugin: PluginInfo,
  servers: McpServerInfo[],
  grants: Grants,
): PluginAllowance {
  const loadsWhole = true
  const offered = plugin.contents.mcpServers
    .map((name) => servers.find((server) => server.name === name))
    .filter((server): server is McpServerInfo => Boolean(server) && server!.grantable !== false)
  const needsManual = offered.filter((server) => server.tools.length === 0).map((server) => server.name)
  const viaMcp = offered.some((server) =>
    grants.mcpAccess.some((entry) => entry.server === server.name && entry.tools.length > 0),
  )
  const allowed = grants.pluginAccess.some((entry) => entry.id === plugin.id) || (!loadsWhole && viaMcp)
  let canAllow: true | string = true
  if (!plugin.installed) canAllow = 'Not installed on this machine.'
  return { canAllow, allowed, servers: offered, needsManual, loadsWhole }
}

/** Allows a plugin: loads it whole where the runtime can, and grants the read-only tools of its listable servers. */
export function allowPlugin(plugin: PluginInfo, allowance: PluginAllowance, grants: Grants): Grants {
  let mcpAccess = grants.mcpAccess
  const grantedTools: { server: string; tools: string[] }[] = []
  // A Codex plugin installed into the Tower's home brings its own MCP servers with it, so they are not also granted by name.
  for (const server of plugin.runtime === 'codex' ? [] : allowance.servers) {
    const entry = mcpAccess.find((item) => item.server === server.name) ?? emptyEntry(server.name)
    const granted = grantAll(entry, server.tools, true)
    const had = new Set(entry.tools.map((tool) => tool.name))
    const added = granted.tools.map((tool) => tool.name).filter((name) => !had.has(name))
    if (added.length > 0) grantedTools.push({ server: server.name, tools: added })
    mcpAccess = [...mcpAccess.filter((item) => item.server !== server.name), granted]
  }
  return {
    mcpAccess: mcpAccess.filter((entry) => entry.tools.length > 0),
    pluginAccess: allowance.loadsWhole
      ? [
          ...grants.pluginAccess.filter((entry) => entry.id !== plugin.id),
          { ...pluginAccessOf(plugin), ...(grantedTools.length > 0 ? { grantedTools } : {}) },
        ]
      : grants.pluginAccess,
  }
}

/** Turns a plugin off. Only the tools allowing it added are revoked; tools granted directly stay. */
export function blockPlugin(plugin: PluginInfo, _allowance: PluginAllowance, grants: Grants): Grants {
  const added = grants.pluginAccess.find((entry) => entry.id === plugin.id)?.grantedTools ?? []
  return {
    mcpAccess: grants.mcpAccess
      .map((entry) => {
        const drop = new Set(added.filter((item) => item.server === entry.server).flatMap((item) => item.tools))
        return drop.size > 0 ? { ...entry, tools: entry.tools.filter((tool) => !drop.has(tool.name)) } : entry
      })
      .filter((entry) => entry.tools.length > 0),
    pluginAccess: grants.pluginAccess.filter((entry) => entry.id !== plugin.id),
  }
}
