import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { ConnectorInfo, McpServerInfo, McpSource } from '../../../src/types.js'
import { listLocalTools, mcpReaderId } from '../../mcp.js'
import { MANAGED_SETTINGS_PATHS } from './managed-settings.js'
import { discoverClaudeConnectors, connectorServerName } from './connectors.js'
import { TOWER_SERVER } from './tools.js'

/** One MCP server entry as Claude Code's own config files write it. */
export interface ClaudeMcpEntry {
  type?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
}

export interface ClaudeMcpSource {
  entry: ClaudeMcpEntry
  source: McpSource
}

export interface ClaudeMcpLocations {
  home?: string
  /** Claude Code's configuration folder (`~/.claude`, or `CLAUDE_CONFIG_DIR`); plugins are installed under it. */
  configDir?: string
  /** The folder of the organisation's `managed-mcp.json`; null to skip it. */
  managedDir?: string | null
  /** Account connectors, as `claude mcp list` reports them. Defaults to asking Claude Code, except when a different
   * home is given: connectors belong to the signed-in account, not to a folder, so there is nothing to ask. */
  connectors?: (repositoryPath: string) => Promise<ConnectorInfo[]>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

async function readJson(path: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

const serversOf = (value: unknown): Record<string, ClaudeMcpEntry> =>
  isRecord(value)
    ? (Object.fromEntries(Object.entries(value).filter(([, entry]) => isRecord(entry))) as Record<
        string,
        ClaudeMcpEntry
      >)
    : {}

/** A plugin's `.mcp.json` is either `{ mcpServers: {...} }` or the server map itself. */
const pluginServersOf = (file: Record<string, unknown>): Record<string, ClaudeMcpEntry> =>
  isRecord(file.mcpServers)
    ? serversOf(file.mcpServers)
    : serversOf(
        Object.fromEntries(
          Object.entries(file).filter(
            ([, value]) => isRecord(value) && ('command' in value || 'url' in value),
          ),
        ),
      )

const expandRoot = <T>(value: T, root: string): T =>
  JSON.parse(JSON.stringify(value).replaceAll('${CLAUDE_PLUGIN_ROOT}', root.replace(/\\/g, '\\\\'))) as T

/** Server names become permission keys and agent ids, so a plugin's are flattened to plain identifiers. */
const pluginServerName = (plugin: string, server: string) =>
  `plugin-${plugin}-${server}`.replace(/[^A-Za-z0-9_.-]+/g, '-')

/** MCP servers that installed Claude Code plugins provide. Their names are `plugin-<plugin>-<server>`. */
async function readPluginServers(configDir: string): Promise<Record<string, ClaudeMcpEntry>> {
  const installed = await readJson(join(configDir, 'plugins', 'installed_plugins.json'))
  const found: Record<string, ClaudeMcpEntry> = {}
  for (const [key, installs] of Object.entries(isRecord(installed.plugins) ? installed.plugins : {})) {
    const plugin = key.split('@')[0]
    const install = Array.isArray(installs) ? installs.find(isRecord) : undefined
    const root = install && typeof install.installPath === 'string' ? install.installPath : null
    if (!root) continue
    const manifest = await readJson(join(root, '.claude-plugin', 'plugin.json'))
    const files = [await readJson(join(root, '.mcp.json'))]
    const declared: Record<string, ClaudeMcpEntry> = {
      ...pluginServersOf(files[0]),
      ...(isRecord(manifest.mcpServers) ? serversOf(manifest.mcpServers) : {}),
      ...(typeof manifest.mcpServers === 'string'
        ? pluginServersOf(await readJson(resolve(root, manifest.mcpServers)))
        : {}),
    }
    for (const [server, entry] of Object.entries(declared)) {
      found[pluginServerName(plugin, server)] = expandRoot(entry, root)
    }
  }
  return found
}

const tag = (entries: Record<string, ClaudeMcpEntry>, source: McpSource): Record<string, ClaudeMcpSource> =>
  Object.fromEntries(Object.entries(entries).map(([name, entry]) => [name, { entry, source }]))

/** Where Claude Code reads the organisation's MCP servers on this platform. */
export const managedMcpDir = (platform: NodeJS.Platform = process.platform): string | null =>
  platform in MANAGED_SETTINGS_PATHS
    ? dirname(MANAGED_SETTINGS_PATHS[platform as keyof typeof MANAGED_SETTINGS_PATHS].replace(/\\/g, '/'))
    : null

/**
 * The MCP servers the person has set up for Claude Code that apply to this repository, each with where it was
 * found: installed plugins, their user-level servers, the repository's `.mcp.json`, the ones Claude Code keeps
 * for this folder, and the organisation's managed file. A later source wins. Tower-driven runs read no setting
 * source, so this is the only way a server reaches a governed run.
 */
export async function readClaudeMcpSources(
  repositoryPath: string,
  locations: ClaudeMcpLocations = {},
): Promise<Record<string, ClaudeMcpSource>> {
  const home = locations.home ?? homedir()
  const configDir = locations.configDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude')
  const managedDir = locations.managedDir === undefined ? managedMcpDir() : locations.managedDir
  const root = resolve(repositoryPath)
  const user = await readJson(join(home, '.claude.json'))
  const project = await readJson(join(root, '.mcp.json'))
  const local = isRecord(user.projects) && isRecord(user.projects[root]) ? user.projects[root] : {}
  const managed = managedDir ? await readJson(join(managedDir, 'managed-mcp.json')) : {}
  const merged = {
    ...tag(await readPluginServers(configDir), 'plugin'),
    ...tag(serversOf(user.mcpServers), 'user'),
    ...tag(serversOf(project.mcpServers), 'project'),
    ...tag(serversOf((local as Record<string, unknown>).mcpServers), 'local'),
    ...tag(serversOf(managed.mcpServers), 'managed'),
  }
  delete merged[TOWER_SERVER]
  return merged
}

/** Just the server entries, by name, as `--mcp-config` takes them. */
export async function readClaudeMcpConfigs(
  repositoryPath: string,
  locations: ClaudeMcpLocations | string = {},
): Promise<Record<string, ClaudeMcpEntry>> {
  // A bare string is the home folder, as this function was first called.
  const resolved = typeof locations === 'string' ? { home: locations, managedDir: null } : locations
  const sources = await readClaudeMcpSources(repositoryPath, resolved)
  return Object.fromEntries(Object.entries(sources).map(([name, { entry }]) => [name, entry]))
}

export async function discoverClaudeMcpServers(
  repositoryPath: string,
  locations: ClaudeMcpLocations | string = {},
): Promise<McpServerInfo[]> {
  const resolved = typeof locations === 'string' ? { home: locations, managedDir: null } : locations
  const sources = await readClaudeMcpSources(repositoryPath, resolved)
  const refreshedAt = new Date().toISOString()
  // Account connectors (Atlassian, GitHub…) are not in any file; Claude Code itself reports them. Their tools
  // cannot be listed without a model, so they are granted by naming tools, like hosted servers.
  const connectors: McpServerInfo[] = (await (resolved.connectors ?? (resolved.home ? async () => [] : discoverClaudeConnectors))(repositoryPath).catch(() => []))
    .filter((connector) => connector.source === 'account')
    .map((connector) => ({
      name: connectorServerName(connector.id),
      readerId: mcpReaderId(connectorServerName(connector.id)),
      type: 'remote' as const,
      enabled: !/fail|auth/i.test(connector.status),
      tools: [],
      error: 'Connector tools cannot be listed by the Tower; add tool names manually (for example getJiraIssue).',
      source: 'account' as const,
      refreshedAt,
      grantable: true,
      note: `Your claude.ai connector "${connector.name}" (${connector.status}). Allowing it starts Tower runs without the strict MCP filter that hides account connectors; the repository's grants and the Tower hook still decide which tools run.`,
    }))
  const fromFiles = await Promise.all(
    Object.entries(sources).map(async ([name, { entry, source }]): Promise<McpServerInfo> => {
      const base = { name, readerId: mcpReaderId(name), enabled: true, source, refreshedAt, grantable: true }
      if (!entry.command) {
        return {
          ...base,
          type: 'remote',
          tools: [],
          error: 'Remote servers cannot be listed by the Tower; add tool names manually.',
        }
      }
      try {
        const tools = await listLocalTools(
          { command: [entry.command, ...(entry.args ?? [])], environment: entry.env },
          repositoryPath,
        )
        return { ...base, type: 'local', tools, error: null }
      } catch (error) {
        return {
          ...base,
          type: 'local',
          tools: [],
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }),
  )
  return [...fromFiles, ...connectors]
}
