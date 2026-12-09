/**
 * The environment a runtime or a sandboxed command starts with. It is built from an allowlist, never by
 * passing the Tower's own environment through: the person's model overrides once silently moved a Claude Code
 * session to another vendor's model (adapters-scoping.md §14.1), and credentials must reach only what needs them.
 */

/** Always passed when present: what a process needs to find programs, a home and a locale. */
export const BASE_VARIABLES = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TERM', 'TMPDIR', 'TZ']

/** Variables that change which model or endpoint a runtime uses. Never passed, even when allowed by name. */
export const MODEL_OVERRIDE_VARIABLES = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  'OPENAI_BASE_URL',
]

export interface ChildEnvironmentOptions {
  /** Further variables to pass through by name when present. */
  allow?: string[]
  /** Values the Tower chooses; they win over anything passed through. */
  set?: Record<string, string>
}

export interface ChildEnvironment {
  env: Record<string, string>
  /** Names of the variables left out, so a launch can record what it did not pass. Never their values. */
  dropped: string[]
}

export function childEnvironment(
  base: NodeJS.ProcessEnv,
  { allow = [], set = {} }: ChildEnvironmentOptions = {},
): ChildEnvironment {
  const blocked = new Set(MODEL_OVERRIDE_VARIABLES)
  const allowed = new Set([...BASE_VARIABLES, ...allow])
  const env: Record<string, string> = {}
  const dropped: string[] = []
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined) continue
    if (!blocked.has(name) && (allowed.has(name) || name.startsWith('LC_'))) env[name] = value
    else dropped.push(name)
  }
  for (const [name, value] of Object.entries(set)) {
    if (blocked.has(name)) continue
    env[name] = value
  }
  return { env, dropped: dropped.sort() }
}
