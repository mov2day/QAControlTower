import type { OrgPolicy } from '../../../src/types.js'
import { HARD_DENY_BASH, HARD_DENY_EDIT, HARD_DENY_READ } from '../../catalog.js'
import { bashPatternToRule, pathRule } from './compile.js'

/**
 * Claude Code's managed settings for administrators to install on each machine. They sit above every other
 * settings file, so what they deny no repository, person or command line can allow again. The Tower only
 * writes the file's content; installing it needs administrator rights on the machine.
 */

/** Where Claude Code reads managed settings, per platform. */
export const MANAGED_SETTINGS_PATHS = {
  darwin: '/Library/Application Support/ClaudeCode/managed-settings.json',
  linux: '/etc/claude-code/managed-settings.json',
  win32: 'C:\\Program Files\\ClaudeCode\\managed-settings.json',
} as const

export interface ManagedSettingsExport {
  paths: typeof MANAGED_SETTINGS_PATHS
  settings: {
    permissions: { deny: string[]; disableBypassPermissionsMode: 'disable' }
    disableAllHooks: false
  }
  /** What the file does not do, or what has not been tested; shown next to the download. */
  notes: string[]
}

export function managedSettingsFor(org: OrgPolicy | null | undefined): ManagedSettingsExport {
  const deny = [
    ...HARD_DENY_READ.map((pattern) => pathRule('Read', pattern)),
    ...['.claude/control-tower/secret.json', '**/.claude/control-tower/secret.json'].map((pattern) =>
      pathRule('Read', pattern),
    ),
    ...HARD_DENY_EDIT.map((pattern) => pathRule('Edit', pattern)),
    ...['.claude/control-tower/**', '**/.claude/control-tower/**'].map((pattern) =>
      pathRule('Edit', pattern),
    ),
    ...HARD_DENY_BASH.map(bashPatternToRule),
    ...(org?.denyRead ?? []).map((pattern) => pathRule('Read', pattern)),
    ...(org?.denyEdit ?? []).map((pattern) => pathRule('Edit', pattern)),
    ...(org?.denyCommands ?? []).map(bashPatternToRule),
  ]
  const notes = [
    'Deny rules here apply to every Claude Code session on the machine, governed repository or not.',
    'It does not install the Tower hook: the hook runs from each governed repository, and a managed hook would block sessions in repositories the Tower does not govern.',
    'disableAllHooks is set to false here so a repository’s or person’s settings cannot switch the hooks off. That this wins over a local setting has not been tested yet.',
    'Model override variables (for example CLAUDE_CODE_SUBAGENT_MODEL) cannot be removed by settings; sessions that have them are flagged by the hook.',
  ]
  if (org?.allowedHosts.length) {
    notes.push(
      'The organisation’s allowed hosts are not expressed here: Claude Code settings can allow hosts but not forbid all others. Each repository publish narrows the web reader to them, and the Tower hook refuses any other destination and keeps the web to the quarantined reader. A session without the hook is not limited by them.',
    )
  }
  return {
    paths: MANAGED_SETTINGS_PATHS,
    settings: {
      permissions: { deny: [...new Set(deny)], disableBypassPermissionsMode: 'disable' },
      disableAllHooks: false,
    },
    notes,
  }
}
