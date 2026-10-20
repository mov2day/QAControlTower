export type RuleKind = 'read' | 'edit' | 'bash' | 'webfetch'

const CATCH_ALL: Record<RuleKind, RegExp> = {
  read: /^(\*\*?|\*\*\/\*)$/,
  edit: /^(\*\*?|\*\*\/\*)$/,
  bash: /^\*+$/,
  webfetch: /^(\*+|https?:\/\/\*+|\*:\/\/\*+|https?\*)$/i,
}

/** A pattern that allows everything for this kind of rule. */
export const isCatchAll = (kind: RuleKind, pattern: string) => CATCH_ALL[kind].test(pattern.trim())

/** The folder a rule would cover, as the glob a person means when they pick it. */
export const folderGlob = (dir: string) => (dir === '' ? '**' : `${dir.replace(/\/+$/, '')}/**`)

/**
 * Turns the plugin's rule id into a sentence: "DENY:infra/**" → denied by a rule, and so on.
 * Falls back to the raw id so nothing is ever hidden.
 */
export function describeRule(ruleId: string): string {
  if (ruleId.startsWith('DENY:')) return `a deny rule matches (${ruleId.slice(5)})`
  if (ruleId.startsWith('ALLOW:')) return `an allow rule matches (${ruleId.slice(6)})`
  switch (ruleId) {
    case 'DEFAULT-DENY':
      return 'no allow rule matches, and the default is deny'
    case 'DEFAULT-ALLOW':
      return 'nothing denies it, and the default is allow'
    case 'PATH-OUTSIDE-REPOSITORY':
      return 'the path is outside the repository'
    case 'ORG-DENY':
      return 'an emergency deny is in force'
    case 'POLICY-REVOKED':
      return 'this repository is revoked'
    default:
      return ruleId.startsWith('OPENCODE-') ? "OpenCode's own permission denies it" : ruleId
  }
}

/**
 * Asks a person to type a word before something risky goes ahead. The prompt is injectable so the
 * behaviour can be tested without a browser dialog.
 */
export function confirmPhrase(
  message: string,
  phrase: string,
  ask: (text: string) => string | null = (text) =>
    (globalThis as { prompt?: (message: string) => string | null }).prompt?.(text) ?? null,
): boolean {
  const typed = ask(`${message}\n\nType ${phrase} to continue.`)
  return typed !== null && typed.trim().toUpperCase() === phrase.toUpperCase()
}

export interface RuleRow {
  effect: 'allow' | 'deny'
  pattern: string
  layer: 'builtin' | 'baseline' | 'organisation' | 'agent'
  locked: boolean
  matches: number | null
  sample: string[]
  shadowedBy?: { layer: RuleRow['layer']; pattern: string }
  coveredBy?: string
}

export interface RuleFinding {
  level: 'confirm' | 'warn' | 'info'
  code: string
  pattern?: string
  message: string
}

export interface RulesCheck {
  kind: RuleKind
  mode: 'allowlist' | 'blocklist'
  rows: RuleRow[]
  findings: RuleFinding[]
  summary: string
}

export type AgentRulesCheck = Record<RuleKind, RulesCheck>

export const LAYER_LABEL: Record<Exclude<RuleRow['layer'], 'agent'>, string> = {
  builtin: 'Protected by the Tower',
  baseline: 'Repository baseline',
  organisation: 'Organisation policy',
}

export const PRESETS: { label: string; hint: string; allow: string[] }[] = [
  { label: 'Tests only', hint: 'tests/**', allow: ['tests/**'] },
  { label: 'Tests and source', hint: 'tests/**, src/**', allow: ['tests/**', 'src/**'] },
  { label: 'Docs only', hint: 'docs/**', allow: ['docs/**'] },
]
