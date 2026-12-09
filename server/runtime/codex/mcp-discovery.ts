import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { McpServerInfo, McpSource } from '../../../src/types.js'
import { listLocalTools, mcpReaderId } from '../../mcp.js'
import { parseToml, type TomlTable } from './toml.js'

/**
 * MCP servers as Codex configures them (`[mcp_servers.<name>]`). The Tower drives Codex from its own home, so the
 * person's `~/.codex` servers are not applied to a run by themselves. They are listed, and the person can allow
 * one: only then does publishing write its definition (see `serverDefinition`) into the repository's Codex config.
 * Reading is read-only: nothing is written to the person's folder.
 */

/**
 * What is safe to copy into a repository file for a user-level server: how to start or reach it, never values that
 * may be secrets. Environment variables are forwarded by name (`env_vars`) from the Tower's own environment.
 */
export function serverDefinition(entry: TomlTable): TomlTable {
  const out: TomlTable = {}
  for (const key of ['command', 'url', 'cwd', 'bearer_token_env_var'] as const) {
    if (typeof entry[key] === 'string') out[key] = entry[key]
  }
  const args = strings(entry.args)
  if (args.length > 0) out.args = args
  const names = [
    ...(isTable(entry.env) ? Object.keys(entry.env) : []),
    ...strings(entry.env_vars),
  ]
  if (names.length > 0) out.env_vars = [...new Set(names)]
  return out
}

/** The person's own Codex folder: `CODEX_HOME`, else `~/.codex`. */
export const userCodexHome = (env: NodeJS.ProcessEnv = process.env): string =>
  env.CODEX_HOME ?? join(homedir(), '.codex')

const isTable = (value: unknown): value is TomlTable =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** The `mcp_servers` table of one config file; empty when the file is missing or unreadable. */
export async function readMcpServerTable(configPath: string): Promise<Record<string, TomlTable>> {
  try {
    const { data } = parseToml(await readFile(configPath, 'utf8'))
    const table = data.mcp_servers
    return isTable(table)
      ? (Object.fromEntries(Object.entries(table).filter(([, entry]) => isTable(entry))) as Record<
          string,
          TomlTable
        >)
      : {}
  } catch {
    return {}
  }
}

export interface DiscoveredEntry {
  name: string
  entry: TomlTable
  source: McpSource
  /** Where relative paths in the entry resolve from. */
  base: string
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

async function describe(
  found: DiscoveredEntry,
  repositoryPath: string,
  refreshedAt: string,
): Promise<McpServerInfo> {
  const { name, entry, source, base } = found
  const remote = typeof entry.url === 'string'
  const grantable = true
  const info: McpServerInfo = {
    name,
    readerId: mcpReaderId(name),
    type: remote ? 'remote' : 'local',
    enabled: entry.enabled !== false,
    tools: [],
    error: null,
    source,
    refreshedAt,
    grantable,
    ...(source === 'user'
      ? {
          note: 'Found in your own Codex configuration. Allowing it copies its command and address, never its secret values, into the repository’s .codex/config.toml.',
        }
      : {}),
  }
  if (remote)
    return { ...info, error: 'Remote servers cannot be listed by the Tower; add tool names manually.' }
  if (info.enabled === false) return { ...info, error: 'Disabled in the Codex configuration.' }
  const command = typeof entry.command === 'string' ? entry.command : null
  if (!command) return { ...info, error: 'No command configured.' }
  const environment = isTable(entry.env)
    ? Object.fromEntries(
        Object.entries(entry.env).filter((pair): pair is [string, string] => typeof pair[1] === 'string'),
      )
    : undefined
  try {
    const cwd = typeof entry.cwd === 'string' ? resolve(base, entry.cwd) : repositoryPath
    const resolvedCommand = command.startsWith('.') ? resolve(cwd, command) : command
    return {
      ...info,
      tools: await listLocalTools({ command: [resolvedCommand, ...strings(entry.args)], environment }, cwd),
    }
  } catch (error) {
    return { ...info, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Servers for a repository: those Codex resolves through the Tower's home and the repository (`effective`), then
 * the person's own that Codex would not apply to a Tower run, listed as information only.
 */
export async function discoverCodexMcp(input: {
  repositoryPath: string
  effective: Record<string, TomlTable>
  towerHome: string
  userHome: string
  /** Servers the person's enabled plugins provide, by name; listed as grantable, never started by the plugin. */
  pluginServers?: Record<string, TomlTable>
}): Promise<McpServerInfo[]> {
  const project = await readMcpServerTable(join(input.repositoryPath, '.codex', 'config.toml'))
  const user = await readMcpServerTable(join(input.userHome, 'config.toml'))
  const found: DiscoveredEntry[] = [
    ...Object.entries(input.effective).map(([name, entry]) => ({
      name,
      entry,
      source: (name in project ? 'project' : 'tower') as McpSource,
      base: name in project ? input.repositoryPath : input.towerHome,
    })),
    ...Object.entries(user)
      .filter(([name]) => !(name in input.effective) && resolve(input.userHome) !== resolve(input.towerHome))
      .map(([name, entry]) => ({ name, entry, source: 'user' as McpSource, base: input.userHome })),
    ...Object.entries(input.pluginServers ?? {})
      .filter(([name]) => !(name in input.effective))
      .map(([name, entry]) => ({ name, entry, source: 'plugin' as McpSource, base: input.userHome })),
  ]
  const refreshedAt = new Date().toISOString()
  return Promise.all(found.map((item) => describe(item, input.repositoryPath, refreshedAt)))
}
