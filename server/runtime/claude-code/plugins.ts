import { homedir } from 'node:os'
import { pluginAppliesTo } from '../../policy.js'
import { hashFolder } from '../../folder-hash.js'
import { join, resolve } from 'node:path'
import type { Binding, PluginInfo } from '../../../src/types.js'
import { isRecord, readJsonFile, readPluginContents } from '../../plugin-contents.js'
import { dirname } from 'node:path'
import { readdir } from 'node:fs/promises'
import { MANAGED_SETTINGS_PATHS } from './managed-settings.js'

export interface ClaudePluginLocations {
  home?: string
  configDir?: string
  /** Folder of the organisation's `managed-settings.json`; null to skip it. */
  managedDir?: string | null
}

type Source = PluginInfo['source']

const managedDirOf = (): string | null =>
  process.platform in MANAGED_SETTINGS_PATHS
    ? dirname(MANAGED_SETTINGS_PATHS[process.platform as keyof typeof MANAGED_SETTINGS_PATHS].replace(/\\/g, '/'))
    : null

const enabledIn = (settings: Record<string, unknown>): Record<string, boolean> =>
  isRecord(settings.enabledPlugins)
    ? Object.fromEntries(
        Object.entries(settings.enabledPlugins).filter(
          (pair): pair is [string, boolean] => typeof pair[1] === 'boolean',
        ),
      )
    : {}

/**
 * Plugins Claude Code has installed for the person, with whether each is switched on and where that was decided.
 * Later settings win, as in Claude Code: user, then the repository, then the repository's local file, then the
 * organisation's managed file. Read-only.
 */
export async function discoverClaudePlugins(
  repositoryPath: string,
  locations: ClaudePluginLocations = {},
): Promise<PluginInfo[]> {
  const home = locations.home ?? homedir()
  const configDir = locations.configDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude')
  const managedDir = locations.managedDir === undefined ? managedDirOf() : locations.managedDir
  const root = resolve(repositoryPath)

  const layers: [Source, Record<string, boolean>][] = [
    ['user', enabledIn(await readJsonFile(join(configDir, 'settings.json')))],
    ['project', enabledIn(await readJsonFile(join(root, '.claude', 'settings.json')))],
    ['local', enabledIn(await readJsonFile(join(root, '.claude', 'settings.local.json')))],
    ['managed', managedDir ? enabledIn(await readJsonFile(join(managedDir, 'managed-settings.json'))) : {}],
  ]
  const state = new Map<string, { enabled: boolean; source: Source }>()
  for (const [source, enabled] of layers) {
    for (const [id, value] of Object.entries(enabled)) state.set(id, { enabled: value, source })
  }

  const installed = await readJsonFile(join(configDir, 'plugins', 'installed_plugins.json'))
  const installs = isRecord(installed.plugins) ? installed.plugins : {}
  const ids = new Set([...Object.keys(installs), ...state.keys()])
  const plugins: PluginInfo[] = []
  for (const id of [...ids].sort()) {
    const [name, marketplace = ''] = id.split('@')
    const install = Array.isArray(installs[id]) ? installs[id].find(isRecord) : undefined
    const path = install && typeof install.installPath === 'string' ? install.installPath : null
    const manifest = path ? await readJsonFile(join(path, '.claude-plugin', 'plugin.json')) : {}
    const declared = path
      ? Object.keys({
          ...(isRecord((await readJsonFile(join(path, '.mcp.json'))).mcpServers)
            ? ((await readJsonFile(join(path, '.mcp.json'))).mcpServers as object)
            : {}),
          ...(isRecord(manifest.mcpServers) ? manifest.mcpServers : {}),
        })
      : []
    const known = state.get(id)
    plugins.push({
      id,
      name,
      marketplace,
      runtime: 'claude-code',
      version: install && typeof install.version === 'string' ? install.version : null,
      description: typeof manifest.description === 'string' ? manifest.description : null,
      source: known?.source ?? 'user',
      enabled: known?.enabled ?? false,
      installed: path !== null,
      path,
      contentHash: path ? await hashFolder(path) : null,
      contents: path
        ? await readPluginContents(
            path,
            declared.map((server) => `plugin-${name}-${server}`.replace(/[^A-Za-z0-9_.-]+/g, '-')),
          )
        : { skills: [], agents: [], commands: [], hooks: [], mcpServers: [], apps: [] },
    })
  }
  plugins.push(...(await discoverDesktopPlugins(locations.home ?? homedir(), new Set(plugins.map((p) => p.id)))))
  return plugins
}

/**
 * Plugins the Claude desktop app keeps for the person's account (such as Design), under its own folder:
 * `plugin-list/<account>/<org>/plugins.json` names each one and where its files are. Read-only, macOS layout.
 */
export async function discoverDesktopPlugins(home: string, skip: Set<string> = new Set()): Promise<PluginInfo[]> {
  const base = join(home, 'Library', 'Application Support', 'Claude', 'plugin-list')
  const found: PluginInfo[] = []
  let accounts: string[] = []
  try {
    accounts = (await readdir(base)).map((name) => join(base, name))
  } catch {
    return []
  }
  for (const account of accounts) {
    let orgs: string[] = []
    try {
      orgs = (await readdir(account)).map((name) => join(account, name))
    } catch {
      continue
    }
    for (const org of orgs) {
      const list = await readJsonFile(join(org, 'plugins.json'))
      for (const entry of Array.isArray(list.plugins) ? list.plugins : []) {
        if (!isRecord(entry) || typeof entry.installPath !== 'string') continue
        const manifest = await readJsonFile(join(entry.installPath, '.claude-plugin', 'plugin.json'))
        const name = typeof manifest.name === 'string' ? manifest.name : String(entry.name ?? entry.id)
        const id = `${name}@claude-desktop`
        if (skip.has(id)) continue
        const mcp = await readJsonFile(join(entry.installPath, '.mcp.json'))
        const servers = isRecord(mcp.mcpServers) ? Object.keys(mcp.mcpServers) : []
        found.push({
          id,
          name,
          marketplace: 'claude-desktop',
          runtime: 'claude-code',
          version: typeof manifest.version === 'string' ? manifest.version : null,
          description: typeof manifest.description === 'string' ? manifest.description : null,
          source: 'user',
          enabled: entry.enabled !== false,
          installed: true,
          path: entry.installPath,
          contents: await readPluginContents(
            entry.installPath,
            servers.map((server) => `plugin-${name}-${server}`.replace(/[^A-Za-z0-9_.-]+/g, '-')),
          ),
        })
      }
    }
  }
  return found
}

/**
 * Folders of the installed plugins a binding allows, in the order they were allowed. A plugin that is no longer
 * installed is skipped here; the run still starts, and the Tower's policy still names what it agreed to.
 */
export async function allowedPluginDirs(
  binding: Binding,
  repositoryPath: string,
  locations: ClaudePluginLocations = {},
  /** The stage agent being launched; a plugin limited to other stages is not loaded for it. */
  agentId?: string,
): Promise<string[]> {
  const wanted = (binding.pluginAccess ?? []).filter(
    (entry) => agentId === undefined || pluginAppliesTo(binding, entry, agentId),
  )
  if (wanted.length === 0) return []
  const installed = await discoverClaudePlugins(repositoryPath, locations)
  return wanted
    .map((entry) => {
      const plugin = installed.find((item) => item.id === entry.id)
      // A plugin updated since it was approved is not the one that was agreed to: leave it out until republished.
      if (entry.contentHash && plugin?.contentHash && entry.contentHash !== plugin.contentHash) return undefined
      return plugin?.path
    })
    .filter((path): path is string => typeof path === 'string')
}
