import { access } from 'node:fs/promises'
import { join } from 'node:path'
import type { ClaudeAgent, ClaudeSettings } from './compile.js'

/**
 * Writes Tower configuration into files people also edit by hand. Everything the Tower adds is recorded in
 * a manifest so a later deploy replaces exactly that and nothing else.
 */

export interface ManagedManifest {
  schema: 1
  settings: {
    allow: string[]
    deny: string[]
    hookCommands: string[]
    /** The default agent the Tower set, or null when the person's own choice was kept. */
    agent: string | null
  }
  /** Files the Tower wrote, relative to the repository: agents, commands, skills. */
  files: string[]
}

export class InvalidSettingsError extends Error {}

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function stringList(value: unknown, where: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new InvalidSettingsError(`${where} must be a list of strings.`)
  }
  return value as string[]
}

/** Keeps the person's entries and any of ours still wanted, in place; appends what is new. */
function mergeList(existing: string[], wanted: string[], previous: string[]) {
  const wantedSet = new Set(wanted)
  const previousSet = new Set(previous)
  const kept = existing.filter((entry) => !(previousSet.has(entry) && !wantedSet.has(entry)))
  const added = wanted.filter((entry) => !kept.includes(entry))
  const ours = wanted.filter((entry) => added.includes(entry) || previousSet.has(entry))
  return { list: [...kept, ...added], ours }
}

type HookGroup = { matcher?: string; hooks: Array<{ command?: string } & Json> }

export function mergeSettings(
  existing: unknown,
  managed: ClaudeSettings,
  previous: ManagedManifest | null,
): { settings: Json; manifest: ManagedManifest['settings']; warnings: string[] } {
  if (existing !== null && existing !== undefined && !isObject(existing)) {
    throw new InvalidSettingsError('The settings file must hold a JSON object.')
  }
  const settings: Json = structuredClone((existing as Json | null | undefined) ?? {})
  const warnings: string[] = []
  const before = previous?.settings ?? { allow: [], deny: [], hookCommands: [], agent: null }

  if (settings.permissions !== undefined && !isObject(settings.permissions)) {
    throw new InvalidSettingsError('"permissions" must be an object.')
  }
  const permissions: Json = (settings.permissions as Json | undefined) ?? {}
  const allow = mergeList(
    stringList(permissions.allow, 'permissions.allow'),
    managed.permissions.allow,
    before.allow,
  )
  const deny = mergeList(
    stringList(permissions.deny, 'permissions.deny'),
    managed.permissions.deny,
    before.deny,
  )
  permissions.allow = allow.list
  permissions.deny = deny.list
  permissions.defaultMode = managed.permissions.defaultMode
  settings.permissions = permissions

  if (settings.hooks !== undefined && !isObject(settings.hooks)) {
    throw new InvalidSettingsError('"hooks" must be an object.')
  }
  const hooks: Json = (settings.hooks as Json | undefined) ?? {}
  const managedCommands = [
    ...new Set(
      Object.values(managed.hooks).flatMap((groups) => groups.flatMap((g) => g.hooks.map((h) => h.command))),
    ),
  ]
  const ours = new Set([...before.hookCommands, ...managedCommands])
  const isOurs = (group: HookGroup) =>
    Array.isArray(group.hooks) &&
    group.hooks.some((hook) => typeof hook.command === 'string' && ours.has(hook.command))
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) throw new InvalidSettingsError(`hooks.${event} must be a list.`)
    if (!(event in managed.hooks)) hooks[event] = groups.filter((group) => !isOurs(group as HookGroup))
  }
  for (const [event, wanted] of Object.entries(managed.hooks)) {
    const groups = (Array.isArray(hooks[event]) ? hooks[event] : []) as HookGroup[]
    const result: unknown[] = []
    let placed = false
    for (const group of groups) {
      if (!isOurs(group)) result.push(group)
      else if (!placed) {
        result.push(...wanted)
        placed = true
      }
    }
    if (!placed) result.push(...wanted)
    hooks[event] = result
  }
  for (const event of Object.keys(hooks)) {
    if (
      Array.isArray(hooks[event]) &&
      (hooks[event] as unknown[]).length === 0 &&
      !(event in managed.hooks)
    ) {
      delete hooks[event]
    }
  }
  settings.hooks = hooks

  if (settings.disableAllHooks === true) {
    settings.disableAllHooks = false
    warnings.push(
      'disableAllHooks was true; it was set to false because it would switch the Tower hooks off.',
    )
  }

  let agent: string | null = before.agent
  if (managed.agent) {
    if (settings.agent === undefined || settings.agent === before.agent) {
      settings.agent = managed.agent
      agent = managed.agent
    } else {
      warnings.push(
        `The default agent "${String(settings.agent)}" was kept; the Tower's orchestrator is not the default.`,
      )
      agent = null
    }
  }

  return {
    settings,
    manifest: { allow: allow.ours, deny: deny.ours, hookCommands: managedCommands as string[], agent },
    warnings,
  }
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )

/** Which files may be written: new ones and ones the Tower wrote earlier; never a person's own. */
export async function planFiles(
  repositoryPath: string,
  relatives: string[],
  previous: ManagedManifest | null,
): Promise<{ write: string[]; refuse: string[] }> {
  const owned = new Set(previous?.files ?? [])
  const write: string[] = []
  const refuse: string[] = []
  for (const relative of relatives) {
    if (!(await exists(join(repositoryPath, relative))) || owned.has(relative)) write.push(relative)
    else refuse.push(relative)
  }
  return { write, refuse }
}

export const planAgentFiles = (
  repositoryPath: string,
  agents: ClaudeAgent[],
  previous: ManagedManifest | null,
) =>
  planFiles(
    repositoryPath,
    agents.map((agent) => `.claude/agents/${agent.id}.md`),
    previous,
  )
