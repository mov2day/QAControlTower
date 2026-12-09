import type { PatternPolicy } from '../src/types.js'
import { isCatchAll } from '../src/lib/rules.js'
// @ts-expect-error — plain JS asset deployed verbatim into governed repositories.
import { decide, matchCommand, matchPath, matchUrl } from './assets/control-tower/core.js'

export type RuleKind = 'read' | 'edit' | 'bash' | 'webfetch'
export type RuleLayer = 'builtin' | 'baseline' | 'organisation' | 'agent'

export interface RuleRow {
  effect: 'allow' | 'deny'
  pattern: string
  layer: RuleLayer
  /** Only the agent's own rules can be edited here. */
  locked: boolean
  /** Files in the repository the pattern matches; null when it cannot be counted (commands, URLs). */
  matches: number | null
  sample: string[]
  /** For an allow that a stronger rule cancels. */
  shadowedBy?: { layer: RuleLayer; pattern: string }
  /** For an allow another allow already covers. */
  coveredBy?: string
}

export interface Finding {
  /** `confirm` findings are the ones the editor asks a person to type a confirmation for. */
  level: 'confirm' | 'warn' | 'info'
  code: string
  pattern?: string
  message: string
}

export interface RulesCheck {
  kind: RuleKind
  mode: 'allowlist' | 'blocklist'
  rows: RuleRow[]
  findings: Finding[]
  /** One plain sentence about what this agent can do. */
  summary: string
}

export interface CheckInput {
  kind: RuleKind
  policy: PatternPolicy
  /** Tower-wide protections already present in `policy.deny`. */
  builtIn: string[]
  baseline: string[]
  organisation: string[]
  /** Repository files for counting matches; null when the repository cannot be listed. */
  files: string[] | null
  /** The agent's read policy with every layer applied, to spot "can edit but cannot read". */
  readPolicy?: PatternPolicy
}

const isPathKind = (kind: RuleKind) => kind === 'read' || kind === 'edit'
const matcherFor = (kind: RuleKind) =>
  isPathKind(kind) ? matchPath : kind === 'webfetch' ? matchUrl : matchCommand

/** A concrete string the pattern would match, to ask whether another pattern covers it. */
export const exampleFor = (pattern: string) =>
  pattern
    .replace(/\*\*\//g, 'x/y/')
    .replace(/\*\*/g, 'x/y')
    .replace(/\*/g, 'x')
    .replace(/\?/g, 'x')

/** True when `outer` matches the shape of everything `inner` can match (a good heuristic, not a proof). */
export const covers = (kind: RuleKind, outer: string, inner: string) =>
  outer !== inner && Boolean(matcherFor(kind)(outer, exampleFor(inner)))

/** Files whose edit usually changes how the project builds, ships or trusts code. */
const SENSITIVE_EDIT_SAMPLES = [
  '.github/workflows/ci.yml',
  'package.json',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'Dockerfile',
  'docker-compose.yml',
  '.gitignore',
]

const LAYER_NAME: Record<RuleLayer, string> = {
  builtin: 'a Tower protection',
  baseline: 'the repository baseline',
  organisation: 'the organisation policy',
  agent: "this agent's own deny rule",
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function checkRules(input: CheckInput): RulesCheck {
  const { kind, policy, files } = input
  const matches = matcherFor(kind)
  const findings: Finding[] = []

  const builtIn = new Set(input.builtIn)
  const stronger: { layer: RuleLayer; pattern: string }[] = [
    ...input.builtIn
      .filter((pattern) => policy.deny.includes(pattern))
      .map((pattern) => ({ layer: 'builtin' as const, pattern })),
    ...input.baseline.map((pattern) => ({ layer: 'baseline' as const, pattern })),
    ...input.organisation.map((pattern) => ({ layer: 'organisation' as const, pattern })),
  ]

  const count = (pattern: string): { matches: number | null; sample: string[] } => {
    if (!isPathKind(kind) || !files) return { matches: null, sample: [] }
    const hits = files.filter((file) => matches(pattern, file))
    return { matches: hits.length, sample: hits.slice(0, 5) }
  }

  const rows: RuleRow[] = []
  for (const pattern of policy.deny.filter((entry) => builtIn.has(entry))) {
    rows.push({ effect: 'deny', pattern, layer: 'builtin', locked: true, ...count(pattern) })
  }
  for (const pattern of input.baseline)
    rows.push({ effect: 'deny', pattern, layer: 'baseline', locked: true, ...count(pattern) })
  for (const pattern of input.organisation)
    rows.push({ effect: 'deny', pattern, layer: 'organisation', locked: true, ...count(pattern) })

  const agentDenies = policy.deny.filter((entry) => !builtIn.has(entry))
  for (const pattern of policy.allow) {
    const row: RuleRow = { effect: 'allow', pattern, layer: 'agent', locked: false, ...count(pattern) }
    const blocker =
      stronger.find((rule) => covers(kind, rule.pattern, pattern) || rule.pattern === pattern) ??
      agentDenies
        .map((entry) => ({ layer: 'agent' as const, pattern: entry }))
        .find((rule) => covers(kind, rule.pattern, pattern) || rule.pattern === pattern)
    if (blocker) row.shadowedBy = blocker
    else {
      const broader = policy.allow.find((other) => covers(kind, other, pattern))
      if (broader) row.coveredBy = broader
    }
    rows.push(row)
  }
  for (const pattern of agentDenies)
    rows.push({ effect: 'deny', pattern, layer: 'agent', locked: false, ...count(pattern) })

  const mode = policy.default === 'deny' ? 'allowlist' : 'blocklist'

  if (mode === 'blocklist' && kind !== 'read') {
    findings.push({
      level: 'confirm',
      code: 'blocklist-mode',
      message: `Everything is allowed except the denied rules. For ${kind === 'edit' ? 'editing' : kind === 'bash' ? 'shell commands' : 'network access'} an allowlist is safer.`,
    })
  }

  for (const pattern of policy.allow) {
    if (isCatchAll(kind, pattern)) {
      findings.push({
        level: 'confirm',
        code: 'catch-all-allow',
        pattern,
        message: `"${pattern}" allows everything. Only the protected and denied rules would still apply.`,
      })
    }
    if (/^\s|\s$/.test(pattern) || pattern.trim() === '') {
      findings.push({
        level: 'warn',
        code: 'invalid-pattern',
        pattern,
        message: 'The pattern has leading or trailing spaces, or is empty.',
      })
    }
    if (isPathKind(kind)) {
      if (pattern.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(pattern) || pattern.includes('\\')) {
        findings.push({
          level: 'warn',
          code: 'invalid-pattern',
          pattern,
          message: `"${pattern}" must be relative to the repository, use forward slashes and contain no "..".`,
        })
      }
      if (/\/\*$/.test(pattern) && !/\*\*$/.test(pattern)) {
        findings.push({
          level: 'info',
          code: 'single-star',
          pattern,
          message: `"${pattern}" matches files directly in that folder only. Use "${pattern}*" to include subfolders.`,
        })
      }
    }
    if (kind === 'bash' && /^\*/.test(pattern) && !isCatchAll('bash', pattern)) {
      findings.push({
        level: 'warn',
        code: 'leading-wildcard',
        pattern,
        message: `"${pattern}" starts with a wildcard, so it allows any command that ends this way.`,
      })
    }
    if (kind === 'edit') {
      const touched = SENSITIVE_EDIT_SAMPLES.filter((sample) => matchPath(pattern, sample))
      if (touched.length > 0 && !isCatchAll('edit', pattern)) {
        findings.push({
          level: 'warn',
          code: 'sensitive-allow',
          pattern,
          message: `"${pattern}" also lets the agent change ${touched.join(', ')}, which affect how the project builds or ships.`,
        })
      }
      if (input.readPolicy && !isCatchAll('edit', pattern)) {
        const example = exampleFor(pattern)
        if (decide(input.readPolicy, example, matchPath).decision !== 'allow') {
          findings.push({
            level: 'warn',
            code: 'edit-not-readable',
            pattern,
            message: `The agent can edit "${pattern}" but cannot read it, so it would be changing files blind.`,
          })
        }
      }
    }
  }

  for (const row of rows.filter((entry) => !entry.locked && entry.effect === 'allow')) {
    if (row.shadowedBy) {
      findings.push({
        level: 'warn',
        code: 'shadowed',
        pattern: row.pattern,
        message: `"${row.pattern}" never takes effect: ${LAYER_NAME[row.shadowedBy.layer]} (${row.shadowedBy.pattern}) denies it.`,
      })
    } else if (row.coveredBy) {
      findings.push({
        level: 'info',
        code: 'redundant',
        pattern: row.pattern,
        message: `"${row.pattern}" is already covered by "${row.coveredBy}".`,
      })
    }
  }
  for (const row of rows.filter((entry) => !entry.locked && row_isCountable(entry, files))) {
    if (row.matches === 0) {
      findings.push({
        level: 'info',
        code: 'matches-nothing',
        pattern: row.pattern,
        message: `"${row.pattern}" matches no files yet. That is normal for a folder the agent will create; otherwise check the spelling.`,
      })
    }
  }

  return { kind, mode, rows, findings, summary: summarise(input, rows, mode) }
}

const row_isCountable = (row: RuleRow, files: string[] | null) => files !== null && row.matches !== null

function summarise(input: CheckInput, rows: RuleRow[], mode: 'allowlist' | 'blocklist'): string {
  const { kind } = input
  const allows = rows.filter((row) => row.effect === 'allow' && !row.shadowedBy).map((row) => row.pattern)
  const denies = rows.filter((row) => row.effect === 'deny').length
  const verb = { read: 'read', edit: 'edit', bash: 'run', webfetch: 'fetch' }[kind]
  const thing = { read: 'files', edit: 'files', bash: 'commands', webfetch: 'URLs' }[kind]
  if (mode === 'blocklist') {
    return `Can ${verb} any ${thing.slice(0, -1)} except ${plural(denies, 'denied pattern')}.`
  }
  if (allows.length === 0) {
    return kind === 'webfetch'
      ? 'No network access.'
      : kind === 'bash'
        ? 'Cannot run shell commands.'
        : `Cannot ${verb} any files.`
  }
  const shown = allows.slice(0, 3).join(', ') + (allows.length > 3 ? ` and ${allows.length - 3} more` : '')
  return `Can ${verb} ${plural(allows.length, 'allowed pattern')}: ${shown}.`
}
