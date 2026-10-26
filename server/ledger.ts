import type { LedgerEntry, Run, RunLedger, Stage, StageRun } from '../src/types.js'
import { summarizeRunUsage, totalTokens } from './usage.js'

/**
 * One ordered account of how a run spent its effort: the stages chosen, each attempt, each review round,
 * budget events, operator controls and the escalation. Built from the run record alone, so it can be
 * regenerated for any run and never disagrees with the stored evidence.
 */

const tokensOf = (
  usage: { input: number; output: number; reasoning: number; reportedMessages: number } | undefined,
) =>
  usage && usage.reportedMessages > 0 ? totalTokens({ ...usage, cacheRead: 0, cacheWrite: 0, cost: 0 }) : null

export function buildRunLedger(run: Run): RunLedger {
  const entries: LedgerEntry[] = []
  const usage = summarizeRunUsage(run)

  if (run.scope) {
    entries.push({
      at: run.startedAt,
      kind: 'scope',
      stage: null,
      title: `Stages selected: ${run.scope.stages.join(', ')}`,
      detail:
        `${run.scope.reason} Intent ${run.scope.intent} (${run.scope.source}).` +
        (run.scope.skipped.length > 0 ? ` Not needed: ${run.scope.skipped.join(', ')}.` : ''),
      tokens: null,
      contextTokens: null,
    })
  }

  const attemptEntry = (stage: StageRun, ordinal: number, cause: string): LedgerEntry => ({
    at: stage.endedAt ?? stage.startedAt ?? run.startedAt,
    kind: 'attempt',
    stage: stage.stage,
    title: `${stage.stage} attempt ${ordinal} (${cause}): ${stage.status}`,
    detail: [
      stage.startedAt && stage.endedAt
        ? `${Math.max(0, Math.round((Date.parse(stage.endedAt) - Date.parse(stage.startedAt)) / 1000))}s`
        : null,
      stage.context
        ? `context ~${stage.context.estimatedTokens} tokens${stage.context.sections.some((s) => s.clipped) ? ' (clipped)' : ''}`
        : null,
      stage.denials.length > 0 ? `${stage.denials.length} denial(s)` : null,
    ]
      .filter(Boolean)
      .join(', '),
    tokens: tokensOf(stage.usage),
    contextTokens: stage.context?.estimatedTokens ?? null,
  })
  const seen = new Map<Stage, number>()
  for (const archived of [...(run.attempts ?? [])].sort((a, b) => a.archivedAt.localeCompare(b.archivedAt))) {
    seen.set(archived.stage.stage, (seen.get(archived.stage.stage) ?? 0) + 1)
    entries.push(attemptEntry(archived.stage, archived.ordinal, archived.cause))
  }
  for (const stage of run.stages) {
    if (stage.status === 'pending' && !stage.startedAt) continue
    const ordinal = (seen.get(stage.stage) ?? 0) + 1
    const previous = (run.attempts ?? []).filter((entry) => entry.stage.stage === stage.stage).at(-1)
    entries.push(attemptEntry(stage, ordinal, previous?.supersededBy ?? 'initial'))
    for (const review of stage.autoReviews ?? []) {
      const blocking = review.findings.filter((finding) => finding.severity !== 'minor').length
      entries.push({
        at: review.at,
        kind: 'review',
        stage: stage.stage,
        title: `${stage.stage} review round ${review.round}: ${review.verdict}`,
        detail: [
          review.skipped ? 'no model review: every automated check passed' : null,
          `${blocking} blocking, ${review.findings.length - blocking} minor`,
          review.downgraded ? `${review.downgraded} new major finding(s) treated as notes` : null,
          review.noProgress ? 'same blocking findings as before, so the loop ended' : null,
        ]
          .filter(Boolean)
          .join('; '),
        tokens: tokensOf(review.usage),
        contextTokens: null,
      })
    }
  }

  if (run.budgetWarnedAt) {
    entries.push({
      at: run.budgetWarnedAt,
      kind: 'budget',
      stage: null,
      title: 'Token budget 80% used',
      detail: '',
      tokens: null,
      contextTokens: null,
    })
  }
  for (const request of run.control?.requests ?? []) {
    entries.push({
      at: request.requestedAt,
      kind: 'control',
      stage: request.stage,
      title: `${request.action} requested by ${request.actor}`,
      detail: `${request.status}: ${request.reason}`,
      tokens: null,
      contextTokens: null,
    })
  }
  if (run.escalation) {
    entries.push({
      at: run.escalation.at,
      kind: 'escalation',
      stage: run.escalation.stage,
      title: `Escalated: ${run.escalation.reason.replace(/_/g, ' ')}`,
      detail: run.escalation.detail,
      tokens: null,
      contextTokens: null,
    })
  }

  entries.sort((a, b) => a.at.localeCompare(b.at))
  return { runId: run.id, task: run.task, status: run.status, scope: run.scope ?? null, usage, entries }
}
