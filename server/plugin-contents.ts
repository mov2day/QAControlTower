import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PluginContents } from '../src/types.js'

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** Strict JSON, as Claude Code reads it: a settings file with comments is ignored by Claude Code, so it is here too. */
export async function readJsonFile(path: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

async function entries(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

/** Sub-folders that hold a `SKILL.md`, which is how both runtimes recognise a skill. */
async function skillNames(dir: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await entries(dir)) {
    if (!entry.isDirectory()) continue
    try {
      await readFile(join(dir, entry.name, 'SKILL.md'), 'utf8')
      found.push(entry.name)
    } catch {
      // not a skill folder
    }
  }
  return found.sort()
}

async function markdownNames(dir: string): Promise<string[]> {
  return (await entries(dir))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name.slice(0, -3))
    .sort()
}

/** Hook events in a plugin's `hooks/hooks.json` (either `{ hooks: {...} }` or the event map itself). */
async function hookEvents(root: string): Promise<string[]> {
  const file = await readJsonFile(join(root, 'hooks', 'hooks.json'))
  const events = isRecord(file.hooks) ? file.hooks : file
  return Object.keys(events).sort()
}

/**
 * The names of what a plugin folder bundles. `mcpServers` are the plugin's own server names; the caller maps them
 * to the names the MCP panel uses. Reads names only and never runs anything in the plugin.
 */
export async function readPluginContents(
  root: string,
  mcpServers: string[],
  apps: string[] = [],
): Promise<PluginContents> {
  return {
    skills: await skillNames(join(root, 'skills')),
    agents: await markdownNames(join(root, 'agents')),
    commands: await markdownNames(join(root, 'commands')),
    hooks: await hookEvents(root),
    mcpServers,
    apps,
  }
}
