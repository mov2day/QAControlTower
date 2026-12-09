import type { Run, RunUsageSummary, Stage, StageRun, StageUsage, Usage } from '../src/types.js'

/** Tokens and cost per run, split into the work, the rework it needed and the reviews of it. */

export const emptyUsage = (): Usage => ({
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
  reportedMessages: 0,
})

export function addUsage(a: Usage, b: Usage | undefined): Usage {
  if (!b) return a
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    reasoning: a.reasoning + b.reasoning,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    cost: a.cost + b.cost,
    reportedMessages: a.reportedMessages + b.reportedMessages,
  }
}

/** Tokens the model read and wrote. Cache reads are cheap repeats of input and are reported separately. */
export const totalTokens = (usage: Usage) => usage.input + usage.output + usage.reasoning

/**
 * Archived attempts hold the usage of each superseded try, and the current stage holds the latest. Reviews
 * live on the current stage across every round (archived copies are subsets), so they are counted there only.
 */
export function summarizeRunUsage(run: Run): RunUsageSummary {
  const byStage: StageUsage[] = []
  let total = emptyUsage()
  let work = emptyUsage()
  let rework = emptyUsage()
  let review = emptyUsage()
  let context = 0

  const stages = new Set<Stage>([
    ...(run.attempts ?? []).map((attempt) => attempt.stage.stage),
    ...run.stages.map((stage) => stage.stage),
  ])
  for (const stage of stages) {
    const attempts: StageRun[] = (run.attempts ?? [])
      .filter((attempt) => attempt.stage.stage === stage)
      .sort((a, b) => a.ordinal - b.ordinal)
      .map((attempt) => attempt.stage)
    const current = run.stages.find((entry) => entry.stage === stage)
    if (current) attempts.push(current)

    let stageWork = emptyUsage()
    let stageRework = emptyUsage()
    let stageContext = 0
    attempts.forEach((attempt, index) => {
      if (index === 0) stageWork = addUsage(stageWork, attempt.usage)
      else stageRework = addUsage(stageRework, attempt.usage)
      stageContext += attempt.context?.estimatedTokens ?? 0
    })
    const reviews = current?.autoReviews ?? []
    const stageReview = reviews.reduce((sum, entry) => addUsage(sum, entry.usage), emptyUsage())

    byStage.push({
      stage,
      work: stageWork,
      rework: stageRework,
      review: stageReview,
      attempts: attempts.length,
      reviewRounds: reviews.length,
      contextEstimatedTokens: stageContext,
    })
    work = addUsage(work, stageWork)
    rework = addUsage(rework, stageRework)
    review = addUsage(review, stageReview)
    context += stageContext
  }
  total = addUsage(addUsage(work, rework), review)
  const all = totalTokens(total)
  const reworkSpend = totalTokens(rework) + reviewOfRework(run)
  return {
    reported: total.reportedMessages > 0,
    total,
    totalTokens: all,
    byStage,
    workTokens: totalTokens(work),
    reworkTokens: totalTokens(rework),
    reviewTokens: totalTokens(review),
    reworkShare: all > 0 ? Math.round((reworkSpend / all) * 1000) / 1000 : null,
    contextEstimatedTokens: context,
  }
}

/** Reviews after the first round of a stage only exist because something was sent back. */
function reviewOfRework(run: Run): number {
  let tokens = 0
  for (const stage of run.stages) {
    ;(stage.autoReviews ?? []).forEach((entry, index) => {
      if (index > 0 && entry.usage) tokens += totalTokens(entry.usage)
    })
  }
  return tokens
}
