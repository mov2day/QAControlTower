import type { RunScope, ScopeIntent, Stage } from '../src/types.js'

/**
 * Decides which pipeline stages a request needs, so an analysis request never pays for Implement and
 * Execute. Deterministic on purpose: a model choosing its own scope is not a control. When nothing in the
 * request decides it, the whole enabled pipeline runs: wrongly narrow costs more than wrongly wide.
 */

const INTENT_STAGES: Record<ScopeIntent, Stage[]> = {
  analysis: ['research'],
  plan: ['research', 'plan'],
  change: ['research', 'plan', 'implement', 'execute', 'verify'],
}

const CHANGE_VERBS = [
  'implement',
  'add',
  'fix',
  'create',
  'write',
  'refactor',
  'update',
  'generate',
  'build',
  'make',
  'migrate',
  'remove',
  'delete',
  'rename',
  'change',
  'modify',
  'edit',
  'install',
  'upgrade',
  'patch',
  'repair',
  'rewrite',
  'port',
]
const PLAN_WORDS = ['plan', 'design', 'propose', 'roadmap', 'strategy', 'outline', 'breakdown']
const ANALYSIS_WORDS = [
  'review',
  'analyze',
  'analyse',
  'analysis',
  'explain',
  'investigate',
  'audit',
  'summarize',
  'summarise',
  'assess',
  'compare',
  'check',
  'find',
  'list',
  'describe',
  'understand',
  'research',
  'inspect',
  'why',
  'what',
  'how',
  'where',
  'which',
]

/** "do not implement", "without changing", "no code changes", "analysis only": an explicit ceiling. */
const NEGATED_CHANGE =
  /\b(?:do not|don't|dont|never|without|no|not)\s+(?:\w+\s+){0,2}?(?:implement\w*|chang\w+|modify\w*|edit\w*|writ\w+|code|mak\w+|touch\w*)\b/i
const PLAN_ONLY = /\b(?:plan|planning|design)\s+only\b/i
const READ_ONLY = /\b(?:analysis|research|review|read[- ]only|investigation)\s+only\b|\bread[- ]only\b/i

export const hasExplicitScopeCeiling = (task: string) =>
  READ_ONLY.test(task) || PLAN_ONLY.test(task) || NEGATED_CHANGE.test(task)

const words = (text: string) => text.toLowerCase().match(/[a-z']+/g) ?? []

export function classifyTask(task: string): {
  intent: ScopeIntent | null
  matched: string[]
  reason: string
} {
  const tokens = new Set(words(task))
  const hit = (list: string[]) => list.filter((word) => tokens.has(word))

  if (READ_ONLY.test(task)) {
    return {
      intent: 'analysis',
      matched: ['read-only'],
      reason: 'The request says it is analysis or read-only.',
    }
  }
  if (PLAN_ONLY.test(task)) {
    return { intent: 'plan', matched: ['plan only'], reason: 'The request asks for a plan only.' }
  }
  const negated = NEGATED_CHANGE.exec(task)
  // "Fix X, don't change the API" still asks for a change: only verbs outside the negation count.
  const remaining = new Set(words(task.replace(NEGATED_CHANGE, ' ')))
  const change = CHANGE_VERBS.filter((word) => remaining.has(word))
  const plan = hit(PLAN_WORDS)
  const analysis = hit(ANALYSIS_WORDS)

  if ((negated && change.length === 0) || (change.length === 0 && (plan.length > 0 || analysis.length > 0))) {
    if (plan.length > 0) {
      return {
        intent: 'plan',
        matched: negated ? [negated[0], ...plan] : plan,
        reason: negated
          ? 'The request rules out changing code and asks for a plan.'
          : 'The request asks for a plan, with no change to make.',
      }
    }
    if (analysis.length > 0 || negated) {
      return {
        intent: 'analysis',
        matched: negated ? [negated[0], ...analysis] : analysis,
        reason: negated
          ? 'The request rules out changing code.'
          : 'The request asks for analysis, with no change to make.',
      }
    }
  }
  if (change.length > 0) {
    return { intent: 'change', matched: change, reason: 'The request asks for a change to the code.' }
  }
  return { intent: null, matched: [], reason: 'Nothing in the request says how far the pipeline should go.' }
}

/**
 * Picks the stages for a request from the stages the repository enabled. Never adds a stage that is
 * disabled, and never returns an empty list, except when the request's own ceiling (analysis or plan only) leaves no compatible stage: that is reported as `blocked`.
 */
export function selectStages(task: string, enabled: Stage[], override?: ScopeIntent | null): RunScope {
  const decided = override
    ? { intent: override, matched: [] as string[], reason: `Chosen by the person who started the run.` }
    : classifyTask(task)
  const source: RunScope['source'] = override ? 'override' : decided.intent ? 'auto' : 'default'
  const intent: ScopeIntent = decided.intent ?? 'change'

  const wanted = new Set(INTENT_STAGES[intent])
  let stages = enabled.filter((stage) => wanted.has(stage))
  let reason = decided.reason
  let blocked: string | undefined
  if (stages.length === 0) {
    if (decided.intent && intent !== 'change') {
      // The request set a ceiling (analysis or plan only). Running other stages would exceed it, so stop instead.
      blocked = `This request is ${intent === 'analysis' ? 'analysis' : 'plan'} only, but this repository has no ${INTENT_STAGES[intent].join(' or ')} stage enabled. Enable ${INTENT_STAGES[intent].join(' or ')} in the pipeline, or start a run that is allowed to change code.`
    } else {
      stages = [...enabled]
      reason = `${reason} None of those stages is enabled here, so every enabled stage runs.`
    }
  }
  return {
    intent,
    stages,
    skipped: enabled.filter((stage) => !stages.includes(stage)),
    source,
    reason,
    matched: decided.matched,
    ...(blocked ? { blocked } : {}),
  }
}
