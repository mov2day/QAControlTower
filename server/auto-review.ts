import type {
  AutoReview,
  Budgets,
  CheckResult,
  CommandRecord,
  DenialRecord,
  ReviewFinding,
  ReviewFlag,
  Stage,
} from '../src/types.js'

export type Verdict = AutoReview['verdict']

export const REVIEW_RUBRIC: Record<Stage, string> = {
  research: [
    'Research reports facts about the codebase and sources. Designs, test plans and example code are the',
    "planner's job and are out of scope here: do not grade them.",
    'Every factual claim cites a repository file (path, ideally line) or a URL returned by the web-reader.',
    'Relevant modules, conventions and existing tests are identified; nothing important is obviously missing.',
    'Existing coverage of the behaviour in scope is stated, including what has no test. Blocking only when a',
    'planner relying on the report would duplicate existing tests or miss an obvious gap.',
    'Test infrastructure the plan depends on is reported: framework, data setup and the run command.',
    'Risk signals (money, authentication, personal data, data loss, integrations) are reported where the code shows them.',
    'Unknowns and open questions are stated explicitly rather than guessed.',
    'No speculation is presented as fact.',
  ].join('\n'),
  plan: [
    'Success criteria are objective and verifiable.',
    'Changes are ordered and name exact file paths.',
    'Verification names a concrete command the Executer is allowed to run.',
    'Risks and decisions needing a human are called out.',
    'The plan follows from the research and does not exceed the task.',
    'For a test plan, these are blocking when missing:',
    '- Risk drives depth: the highest-risk behaviour has the most scenarios, and exclusions are stated with the residual risk.',
    '- Every scenario has an oracle: an observable result that would not hold if the product were broken.',
    '- The top risks have negative, boundary and error-handling scenarios, not only the happy path.',
    '- Every acceptance criterion maps to a scenario or is stated as a gap.',
    '- Test data is created and cleaned up by the tests, not assumed to exist.',
    'Minor: a missing technique label, table formatting, non-functional checks for a low-risk change.',
  ].join('\n'),
  implement: [
    'The diff implements the approved plan and only the plan.',
    'Changes follow existing conventions; no dead code, debug leftovers or unrelated edits.',
    'Tests were not weakened to make them pass.',
    'Denied actions were reported, not worked around.',
    'For test code, these are blocking:',
    '- A planned scenario has no test and the report does not say why.',
    '- A test cannot fail: no assertion, an assertion that is always true, or one that does not check the oracle.',
    '- An assertion was deleted, loosened or skipped, or retries were added to hide a failure.',
    '- Fixed sleeps, dependence on another test or on its order, or reliance on data the test did not create.',
    '- A secret, token or real personal data is written into the code.',
    'For Playwright tests, these are also blocking:',
    '- A locator is a layout selector, `.nth()` on a list or text that changes per run without a stated reason.',
    '- Each test signs in through the UI, hard-codes a host, or relies on records it did not create.',
    '- A test only asserts that a control is visible after a click, not the state the click should cause.',
    '- Reusable widgets or roles are driven by copy-pasted steps instead of a fixture or component object.',
    'Minor: a missing @smoke or feature tag, missing trace or screenshot configuration, a missing accessibility check.',
    'Minor: naming, small duplication, a helper that could be reused.',
  ].join('\n'),
  execute: [
    'Each command, its exit code and relevant output are reported accurately.',
    'The report does not claim success that the exit codes contradict.',
    'Counts match the output. A test that passed only on retry is reported as flaky, and a run of zero tests is not reported as a pass.',
    'Every failure has a class (product, test, environment or unclassified) backed by evidence quoted from the output.',
  ].join('\n'),
  verify: [
    'Every success criterion from the plan is assessed as met or not met with file/line evidence.',
    'A criterion is called met only where a test asserts it and the results show that test passed.',
    'Test quality is judged: tests that could pass on a broken product and weakened assertions are named.',
    'Each product failure has a defect report with steps, expected and actual results, severity and evidence.',
    'Unplanned changes and policy denials are listed.',
    'Residual risk is stated.',
    'The final PASS/FAIL line is consistent with the evidence.',
  ].join('\n'),
}

const PATH_TOKEN =
  /(?:^|[\s`'"(\[])((?:\.{0,2}\/)?(?:[\w.@-]+\/)+[\w.@-]+\.[A-Za-z0-9]{1,8})(?::\d+(?:-\d+)?)?/g

/** Repository-relative file paths an agent cited; URLs are excluded. */
export function citedPaths(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(PATH_TOKEN)) {
    const path = match[1].replace(/^\.\//, '')
    const start = match.index ?? 0
    if (/https?:\/\/\S*$/.test(text.slice(Math.max(0, start - 200), start + 1))) continue
    found.add(path)
  }
  return [...found]
}

const commandPrefix = (pattern: string) => pattern.split('*')[0].trim()

const normalizeUrl = (url: string) => url.replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase()

export function citedUrls(text: string): string[] {
  return [
    ...new Set(
      [...text.matchAll(/https?:\/\/[^\s)>\]"'`]+/g)].map((match) => match[0].replace(/[.,;:]+$/, '')),
    ),
  ]
}

export interface CheckContext {
  stage: Stage
  output: string
  changedFiles: string[]
  missingCitedFiles: string[]
  planText: string
  executerCommands: string[]
  /** URLs the quarantined web-reader actually fetched during this stage. */
  fetchedUrls?: string[]
}

/** Deterministic evidence gathered before the model reviewer runs. */
export function stageChecks(ctx: CheckContext): CheckResult[] {
  const checks: CheckResult[] = []
  if (ctx.stage === 'research') {
    checks.push({
      id: 'cited-files-exist',
      blocking: true,
      passed: ctx.missingCitedFiles.length === 0,
      detail:
        ctx.missingCitedFiles.length === 0
          ? 'Every cited repository path exists.'
          : `Cited paths that do not exist: ${ctx.missingCitedFiles.join(', ')}`,
    })
    const urls = citedUrls(ctx.output)
    if (urls.length > 0) {
      const fetched = new Set((ctx.fetchedUrls ?? []).map(normalizeUrl))
      const unfetched = urls.filter((url) => !fetched.has(normalizeUrl(url)))
      checks.push({
        id: 'cited-urls-fetched',
        blocking: true,
        passed: unfetched.length === 0,
        detail:
          unfetched.length === 0
            ? 'Every cited URL was fetched by the web-reader in this run.'
            : `Cited URLs the web-reader never fetched: ${unfetched.join(', ')}`,
      })
    }
  }
  if (ctx.stage === 'plan') {
    checks.push({
      id: 'plan-written',
      blocking: true,
      passed: ctx.changedFiles.length > 0,
      detail:
        ctx.changedFiles.length > 0
          ? `Plan written to ${ctx.changedFiles.join(', ')}.`
          : 'No plan file was written.',
    })
    const prefixes = ctx.executerCommands.map(commandPrefix).filter(Boolean)
    const text = `${ctx.output}\n${ctx.planText}`
    const named = prefixes.find((prefix) => text.includes(prefix))
    checks.push({
      id: 'verification-command',
      blocking: false,
      passed: prefixes.length === 0 || named !== undefined,
      detail: named
        ? `Names an allowlisted verification command (${named}).`
        : `Names none of the Executer's allowed commands: ${prefixes.join(', ') || '(none)'}.`,
    })
  }
  if (ctx.stage === 'implement') {
    const outside = ctx.changedFiles.filter((file) => {
      const base = file.split('/').pop() ?? file
      return !ctx.planText.includes(file) && !ctx.planText.includes(base)
    })
    checks.push({
      id: 'within-plan',
      blocking: false,
      passed: outside.length === 0,
      detail:
        outside.length === 0
          ? 'Every changed file is named in the plan.'
          : `Changed files the plan does not mention: ${outside.join(', ')}`,
    })
  }
  if (ctx.stage === 'verify') {
    const last =
      ctx.output
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .at(-1) ?? ''
    const ok = /^\W*(PASS|FAIL)\W*$/i.test(last.trim())
    checks.push({
      id: 'verdict-line',
      blocking: true,
      passed: ok,
      detail: ok
        ? `Ends with a verdict line: ${last.trim()}`
        : 'Does not end with a single PASS or FAIL line.',
    })
  }
  return checks
}

export interface ReviewInput {
  task: string
  stage: Stage
  output: string
  diff: string
  planText: string
  commands: CommandRecord[]
  denials: DenialRecord[]
  flags: ReviewFlag[]
  checks: CheckResult[]
  round: number
  /** Findings from the previous review of this stage, so a re-review checks those and nothing new. */
  previousFindings?: ReviewFinding[]
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}\n…[truncated ${text.length - max} chars]` : text

export function buildReviewPrompt(input: ReviewInput): string {
  const sections = [
    `# Stage under review: ${input.stage} (round ${input.round})`,
    `# Original task\n\n${input.task}`,
    `# Rubric\n\n${REVIEW_RUBRIC[input.stage]}`,
  ]
  if (input.planText && input.stage !== 'plan')
    sections.push(`# Approved plan\n\n${clip(input.planText, 12_000)}`)
  sections.push(`# Stage output\n\n${clip(input.output || '(empty)', 20_000)}`)
  if (input.diff) sections.push(`# Diff\n\n${clip(input.diff, 20_000)}`)
  if (input.commands.length > 0) {
    sections.push(
      `# Commands run\n\n${input.commands.map((c) => `$ ${c.command} (exit ${c.exit ?? 'unknown'})\n${clip(c.output, 1500)}`).join('\n\n')}`,
    )
  }
  if (input.denials.length > 0) {
    sections.push(
      `# Policy denials\n\n${input.denials.map((d) => `- ${d.tool} on ${d.target} [${d.ruleId}]`).join('\n')}`,
    )
  }
  if (input.flags.length > 0) {
    sections.push(
      `# Review flags\n\n${input.flags.map((f) => `- ${f.kind}: ${f.file} ${f.detail}`).join('\n')}`,
    )
  }
  const previous = (input.previousFindings ?? []).filter((finding) => finding.severity !== 'minor')
  if (input.round > 1 && previous.length > 0) {
    sections.push(
      [
        '# Previous findings to re-check',
        'This is a re-review of a patched stage. Check ONLY whether these findings are now resolved.',
        'Raise a new blocker only for a regression the patch introduced or a factual error that breaks the next stage.',
        'Anything else you notice is minor and does not block.',
        previous
          .map(
            (finding) => `- [${finding.severity}] ${finding.claim}: ${finding.problem} (${finding.evidence})`,
          )
          .join('\n'),
      ].join('\n\n'),
    )
  }
  sections.push(
    `# Automated checks\n\n${input.checks.map((c) => `- [${c.passed ? 'pass' : 'FAIL'}${c.blocking ? ', blocking' : ''}] ${c.id}: ${c.detail}`).join('\n') || '(none for this stage)'}`,
  )
  sections.push(
    [
      '# Your reply',
      'Verify claims against the repository yourself where you can.',
      'Judge only what this stage is responsible for; work that belongs to a later stage is out of scope.',
      'Use blocker or major only for problems this stage must fix before the next stage can safely build on it.',
      'Suggestions, style and nice-to-haves are minor. Minor findings never block: with only minor findings the verdict is pass.',
      'Reply with ONLY this JSON:',
      '{"verdict":"pass|revise|fail","findings":[{"severity":"blocker|major|minor","claim":"...","evidence":"file:line or URL","problem":"..."}],"feedback":"concrete rework instructions, empty on pass"}',
      'Use "revise" when rework can fix it, "fail" when the stage is fundamentally wrong or unsafe.',
    ].join('\n'),
  )
  return sections.join('\n\n---\n\n')
}

export interface ParsedVerdict {
  verdict: Verdict
  findings: ReviewFinding[]
  feedback: string
  /** Set by `decideVerdict` when it demoted findings that were not about the previous round. */
  downgraded?: number
}

const SEVERITIES = new Set(['blocker', 'major', 'minor'])

/** Accepts a fenced or bare JSON object; anything unrecognisable returns null, never "pass". */
export function parseVerdict(text: string): ParsedVerdict | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1]
  const candidates = [fenced, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)].filter(
    (value): value is string => Boolean(value && value.trim().startsWith('{')),
  )
  for (const candidate of candidates) {
    try {
      const raw = JSON.parse(candidate) as Record<string, unknown>
      const verdict = String(raw.verdict ?? '').toLowerCase()
      if (verdict !== 'pass' && verdict !== 'revise' && verdict !== 'fail') continue
      const findings = (Array.isArray(raw.findings) ? raw.findings : [])
        .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
        .map((item) => ({
          severity: (SEVERITIES.has(String(item.severity))
            ? item.severity
            : 'major') as ReviewFinding['severity'],
          claim: String(item.claim ?? ''),
          evidence: String(item.evidence ?? ''),
          problem: String(item.problem ?? ''),
        }))
      return { verdict, findings, feedback: String(raw.feedback ?? '') }
    } catch {
      // try the next candidate
    }
  }
  return null
}

/**
 * A failed blocking check overrides a model "pass": the model never outranks hard evidence.
 * Otherwise severity decides: minor-only findings pass, and a "pass" listing a blocker does not.
 */
export function decideVerdict(
  parsed: ParsedVerdict,
  checks: CheckResult[],
  previous: ReviewFinding[] = [],
): ParsedVerdict {
  parsed = guardScopeCreep(parsed, previous)
  const failed = checks.filter((check) => check.blocking && !check.passed)
  if (failed.length === 0) {
    const serious = parsed.findings.some((finding) => finding.severity !== 'minor')
    if (parsed.verdict !== 'pass' && !serious) return { ...parsed, verdict: 'pass' }
    if (parsed.verdict === 'pass' && parsed.findings.some((finding) => finding.severity === 'blocker')) {
      return { ...parsed, verdict: 'revise' }
    }
    return parsed
  }
  if (parsed.verdict === 'fail') return parsed
  return {
    verdict: 'revise',
    findings: [
      ...failed.map((check) => ({
        severity: 'blocker' as const,
        claim: check.id,
        evidence: 'automated check',
        problem: check.detail,
      })),
      ...parsed.findings,
    ],
    feedback: [...failed.map((check) => `Fix: ${check.detail}`), parsed.feedback].filter(Boolean).join('\n'),
  }
}

const STOP_WORDS = new Set(['the', 'a', 'an', 'is', 'are', 'of', 'to', 'in', 'and', 'or', 'not', 'no', 'for'])

const tokensOf = (finding: ReviewFinding): Set<string> =>
  new Set(
    `${finding.claim} ${finding.problem}`
      .toLowerCase()
      .split(/[^a-z0-9_./-]+/)
      .filter((word) => word.length > 2 && !STOP_WORDS.has(word)),
  )

const fileOf = (evidence: string) => /[\w./-]+\.[A-Za-z0-9]{1,8}/.exec(evidence)?.[0]?.toLowerCase() ?? ''

/** Whether two findings are about the same thing: same cited file and some shared words, or mostly shared words. */
export function sameFinding(a: ReviewFinding, b: ReviewFinding): boolean {
  const left = tokensOf(a)
  const right = tokensOf(b)
  const shared = [...left].filter((word) => right.has(word)).length
  const smaller = Math.min(left.size, right.size)
  if (smaller === 0) return a.evidence !== '' && a.evidence === b.evidence
  const overlap = shared / smaller
  const file = fileOf(a.evidence)
  return overlap >= 0.6 || (file !== '' && file === fileOf(b.evidence) && overlap >= 0.3)
}

const blocking = (findings: ReviewFinding[]) => findings.filter((finding) => finding.severity !== 'minor')

/**
 * In a re-review, a new major finding that is not about the previous findings is the reviewer finding
 * fresh work, not checking the patch: it is kept as a minor note. Blockers always stand.
 */
export function guardScopeCreep(parsed: ParsedVerdict, previous: ReviewFinding[]): ParsedVerdict {
  const earlier = blocking(previous)
  if (earlier.length === 0) return parsed
  let downgraded = 0
  const findings = parsed.findings.map((finding) => {
    if (finding.severity !== 'major' || earlier.some((old) => sameFinding(finding, old))) return finding
    downgraded++
    return { ...finding, severity: 'minor' as const }
  })
  return downgraded === 0 ? parsed : { ...parsed, findings, downgraded }
}

/** The blocking findings are the previous round's, and there are no fewer of them: another round cannot help. */
export function makingNoProgress(current: ReviewFinding[], previous: ReviewFinding[]): boolean {
  const now = blocking(current)
  const before = blocking(previous)
  if (now.length === 0 || before.length === 0) return false
  return (
    now.length >= before.length && now.every((finding) => before.some((old) => sameFinding(finding, old)))
  )
}

/** Rework rounds allowed for a stage: its own limit, else the binding's, else two. */
export function roundsFor(budgets: Budgets, stage: Stage): number {
  return budgets.reviewRoundsByStage?.[stage] ?? budgets.maxReviewRounds ?? 2
}

/** Whether a stage that is out of rounds stops for a person. Unset keeps the earlier rule. */
export function asksWhenExhausted(budgets: Budgets, humanGate: boolean): boolean {
  if (budgets.onRoundsExhausted === 'ask') return true
  if (budgets.onRoundsExhausted === 'accept') return false
  return humanGate
}

export type ReviewAction = 'pass' | 'rework' | 'escalate' | 'continue'

/**
 * `reworksSoFar` counts every non-pass verdict, including the one just recorded. `asksPerson` says
 * whether a stage out of rounds (or going nowhere) stops for a human; otherwise it closes with its
 * findings open. `noProgress` ends the loop early.
 */
export function nextReviewAction(
  verdict: Verdict,
  reworksSoFar: number,
  maxRounds: number,
  humanGate = true,
  noProgress = false,
): ReviewAction {
  if (verdict === 'pass') return 'pass'
  if (reworksSoFar <= maxRounds && !noProgress) return 'rework'
  return humanGate ? 'escalate' : 'continue'
}
