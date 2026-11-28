import { readdir, stat } from 'node:fs/promises'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PluginInfo } from '../../../src/types.js'
import { isRecord, readJsonFile, readPluginContents } from '../../plugin-contents.js'
import { queryCodex } from './readback.js'
import { parseToml, type TomlTable } from './toml.js'

/** The newest version folder of a cached plugin (`plugins/cache/<marketplace>/<name>/<version>`). */
async function latestVersion(dir: string): Promise<{ path: string; version: string } | null> {
  let newest: { path: string; version: string; at: number } | null = null
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const path = join(dir, entry.name)
      const at = (await stat(path)).mtimeMs
      if (!newest || at > newest.at) newest = { path, version: entry.name, at }
    }
  } catch {
    return null
  }
  return newest
}

/** Server names are flattened to `plugin-<plugin>-<server>`, as for Claude Code, so they are plain identifiers. */
export const pluginServerName = (plugin: string, server: string) =>
  `plugin-${plugin}-${server}`.replace(/[^A-Za-z0-9_.-]+/g, '-')

/**
 * MCP servers that the person's enabled Codex plugins provide, by flattened name. Listed and, when allowed,
 * written into the repository's config like the person's own servers; the plugin itself is never loaded.
 */
export async function readCodexPluginServers(userHome: string): Promise<Record<string, TomlTable>> {
  const found: Record<string, TomlTable> = {}
  for (const plugin of await discoverCodexPlugins(userHome)) {
    if (!plugin.enabled || !plugin.installed) continue
    const dir = await latestVersion(join(userHome, 'plugins', 'cache', plugin.marketplace, plugin.name))
    if (!dir) continue
    const file = await readJsonFile(join(dir.path, '.mcp.json'))
    const servers = isRecord(file.mcpServers) ? file.mcpServers : file
    for (const [server, entry] of Object.entries(servers)) {
      if (isRecord(entry)) found[pluginServerName(plugin.name, server)] = entry as TomlTable
    }
  }
  return found
}

/**
 * Plugins in the person's own Codex folder: the `[plugins."name@marketplace"]` tables of `config.toml` say what is
 * switched on, `plugins/cache` holds what is installed. Read-only.
 */
export async function discoverCodexPlugins(userHome: string): Promise<PluginInfo[]> {
  let configured: Record<string, unknown> = {}
  try {
    const { data } = parseToml(await readFile(join(userHome, 'config.toml'), 'utf8'))
    if (isRecord(data.plugins)) configured = data.plugins
  } catch {
    // no readable config: only installed plugins are listed
  }
  const plugins: PluginInfo[] = []
  for (const id of Object.keys(configured).sort()) {
    const [name, marketplace = ''] = id.split('@')
    const entry = configured[id]
    const found = await latestVersion(join(userHome, 'plugins', 'cache', marketplace, name))
    const manifest = found ? await readJsonFile(join(found.path, '.codex-plugin', 'plugin.json')) : {}
    const mcp = found ? await readJsonFile(join(found.path, '.mcp.json')) : {}
    const apps = found ? await readJsonFile(join(found.path, '.app.json')) : {}
    const servers = isRecord(mcp.mcpServers) ? mcp.mcpServers : mcp
    plugins.push({
      id,
      name,
      marketplace,
      runtime: 'codex',
      version: typeof manifest.version === 'string' ? manifest.version : (found?.version ?? null),
      description: typeof manifest.description === 'string' ? manifest.description : null,
      source: 'user',
      enabled: isRecord(entry) ? entry.enabled !== false : true,
      installed: found !== null,
      contents: found
        ? await readPluginContents(
            found.path,
            Object.keys(servers)
              .filter((key) => isRecord(servers[key]))
              .map((key) => pluginServerName(name, key)),
            Object.keys(isRecord(apps.apps) ? apps.apps : {}),
          )
        : { skills: [], agents: [], commands: [], hooks: [], mcpServers: [], apps: [] },
    })
  }
  return plugins
}

interface RpcPlugin {
  id: string
  name: string
  localVersion?: string | null
  version?: string | null
  source?: { type?: string; path?: string }
  installed?: boolean
  enabled?: boolean
  interface?: { displayName?: string | null; shortDescription?: string | null } | null
}

async function contentsOf(path: string, name: string) {
  const mcp = await readJsonFile(join(path, '.mcp.json'))
  const apps = await readJsonFile(join(path, '.app.json'))
  const servers = isRecord(mcp.mcpServers) ? mcp.mcpServers : mcp
  return readPluginContents(
    path,
    Object.keys(servers)
      .filter((key) => isRecord(servers[key]))
      .map((key) => pluginServerName(name, key)),
    Object.keys(isRecord(apps.apps) ? apps.apps : {}),
  )
}

/**
 * Plugins as Codex itself reports them (`plugin/installed`), which is what its own Plugins screen shows: local ones
 * and the ones delivered from the account catalog. Falls back to reading the files when Codex cannot be asked.
 */
export async function discoverCodexPluginsLive(
  userHome: string,
  cwd: string,
  command = 'codex',
): Promise<PluginInfo[]> {
  try {
    const [reply] = await queryCodex(cwd, [{ method: 'plugin/installed', params: {} }], {
      codexHome: userHome,
      command,
      timeoutMs: 45_000,
    })
    if (reply.error) throw new Error(reply.error.message)
    const marketplaces = (reply.result as { marketplaces: { name: string; plugins: RpcPlugin[] }[] }).marketplaces
    const found: PluginInfo[] = []
    for (const market of marketplaces) {
      for (const plugin of market.plugins) {
        if (plugin.installed === false) continue
        const local = plugin.source?.type === 'local' && typeof plugin.source.path === 'string'
        found.push({
          id: plugin.id,
          name: plugin.name,
          marketplace: market.name,
          runtime: 'codex',
          version: plugin.localVersion ?? plugin.version ?? null,
          description: plugin.interface?.shortDescription ?? null,
          displayName: plugin.interface?.displayName ?? null,
          remote: !local,
          source: 'user',
          enabled: plugin.enabled !== false,
          installed: true,
          path: local ? plugin.source!.path! : null,
          contents: local
            ? await contentsOf(plugin.source!.path!, plugin.name)
            : { skills: [], agents: [], commands: [], hooks: [], mcpServers: [], apps: [] },
        })
      }
    }
    return found.sort((a, b) => (a.displayName ?? a.name).localeCompare(b.displayName ?? b.name))
  } catch {
    return discoverCodexPlugins(userHome)
  }
}
