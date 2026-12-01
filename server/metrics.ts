import type { DescribedRuntime, LaunchPath, Run, Stage, TowerState } from '../src/types.js'
import { summarizeRunUsage } from './usage.js'

export interface Metrics {
  windowDays: number
  generatedAt: string
  runs: {
    total: number
    byStatus: Record<string, number>
    /** Mean wall-clock minutes of runs that finished, or null when none did. */
    meanMinutes: number | null
    meanRepairs: number | null
  }
  denials: { ruleId: string; count: number }[]
  escalations: { reason: string; count: number }[]
  /** Time from a stage finishing to a human deciding on it. */
  reviewTurnaround: {
    decided: number
    waiting: number
    meanMinutes: number | null
    maxMinutes: number | null
  }
  autoReview: { pass: number; revise: number; fail: number; skipped: number }
  /** Tokens as the runtime reported them; runs whose runtime reported none are counted apart, not as zero. */
  usage: {
    reportedRuns: number
    unreportedRuns: number
    totalTokens: number
    meanTokensPerRun: number | null
    /** Share of reported tokens spent on rework and the re-reviews it caused. */
    reworkShare: number | null
    cost: number
    byStage: { stage: Stage; tokens: number }[]
    /** Rework rounds per stage, across runs: the number to watch when tuning round limits. */
    reworkRounds: { stage: Stage; rounds: number }[]
    /** Stage sets chosen for runs, so a pipeline that always runs everything is visible. */
    scopes: { intent: string; runs: number }[]
  }
  repositories: { name: string; runs: number; passed: number; denials: number }[]
  /** One entry per calendar day (UTC) of the window, oldest first, zero days included, for charts. */
  daily: { date: string; runs: number; passed: number; failed: number; waiting: number }[]
  /** The window of the same length just before this one, for "up/down versus before" figures. */
  previous: { runs: number; passed: number; finished: number }
}

const WAITING_STATUSES = ['awaiting_review', 'paused', 'recovery_required']
const FAILED_STATUSES = ['failed', 'denied']

const minutesBetween = (from: string | null, to: string | null) => {
  if (!from || !to) return null
  const ms = Date.parse(to) - Date.parse(from)
  return Number.isFinite(ms) && ms >= 0 ? ms / 60_000 : null
}

const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null)
const round = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10)

const tally = <K extends string>(items: K[]) => {
  const counts = new Map<K, number>()
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1])
}

/** Operational numbers for a window of recent runs; everything is derived from stored runs. */
export interface MetricsFilter {
  runtime?: DescribedRuntime | 'unknown'
  launchPath?: LaunchPath | 'unknown'
}

export function computeMetrics(
  state: TowerState,
  windowDays = 30,
  now = new Date(),
  filter: MetricsFilter = {},
): Metrics {
  const since = now.getTime() - windowDays * 86_400_000
  const runs: Run[] = state.runs.filter(
    (run) =>
      Date.parse(run.startedAt) >= since &&
      (!filter.runtime || (run.launch?.runtime ?? 'unknown') === filter.runtime) &&
      (!filter.launchPath || (run.launch?.launchPath ?? 'unknown') === filter.launchPath),
  )

  const matches = (run: Run) =>
    (!filter.runtime || (run.launch?.runtime ?? 'unknown') === filter.runtime) &&
    (!filter.launchPath || (run.launch?.launchPath ?? 'unknown') === filter.launchPath)
  const earlier = state.runs.filter((run) => {
    const at = Date.parse(run.startedAt)
    return at < since && at >= since - windowDays * 86_400_000 && matches(run)
  })
  const days = new Map<
    string,
    { date: string; runs: number; passed: number; failed: number; waiting: number }
  >()
  for (let offset = windowDays - 1; offset >= 0; offset--) {
    const date = new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10)
    days.set(date, { date, runs: 0, passed: 0, failed: 0, waiting: 0 })
  }
  for (const run of runs) {
    // A run from the first, partial day of the window lands in the oldest bucket so the days add up.
    const day = days.get(run.startedAt.slice(0, 10)) ?? days.values().next().value!
    day.runs++
    if (run.status === 'passed') day.passed++
    else if (FAILED_STATUSES.includes(run.status)) day.failed++
    else if (WAITING_STATUSES.includes(run.status)) day.waiting++
  }

  const finished = runs.filter((run) => run.endedAt)
  const durations = finished
    .map((run) => minutesBetween(run.startedAt, run.endedAt))
    .filter((v): v is number => v !== null)

  // A denial still happened when its attempt was later superseded by a rework round, so archived attempts count too.
  const stagesAndAttempts = (run: Run) => [...run.stages, ...(run.attempts ?? []).map((a) => a.stage)]
  const denials = runs.flatMap((run) =>
    stagesAndAttempts(run).flatMap((stage) => stage.denials.map((denial) => denial.ruleId)),
  )
  const escalations = runs.flatMap((run) => (run.escalation ? [run.escalation.reason] : []))

  const stages = runs.flatMap((run) => run.stages)
  const decided = stages.filter((stage) => stage.review)
  const turnarounds = decided
    .map((stage) => minutesBetween(stage.endedAt, stage.review!.at))
    .filter((v): v is number => v !== null)
  const waiting = stages.filter((stage) => stage.status === 'awaiting_review').length

  const reviews = stages.flatMap((stage) => stage.autoReviews ?? [])
  const verdicts = { pass: 0, revise: 0, fail: 0, skipped: 0 }
  for (const review of reviews) {
    if (review.skipped) verdicts.skipped++
    else verdicts[review.verdict]++
  }

  const summaries = runs.map((run) => summarizeRunUsage(run))
  const reported = summaries.filter((summary) => summary.reported)
  const spent = reported.reduce((sum, summary) => sum + summary.totalTokens, 0)
  const reworkSpent = reported.reduce(
    (sum, summary) => sum + (summary.reworkShare ?? 0) * summary.totalTokens,
    0,
  )
  const stageTokens = new Map<Stage, number>()
  for (const summary of reported) {
    for (const entry of summary.byStage) {
      const tokens = [entry.work, entry.rework, entry.review].reduce(
        (sum, usage) => sum + usage.input + usage.output + usage.reasoning,
        0,
      )
      stageTokens.set(entry.stage, (stageTokens.get(entry.stage) ?? 0) + tokens)
    }
  }
  const rounds = new Map<Stage, number>()
  for (const run of runs) {
    for (const attempt of run.attempts ?? []) {
      if (attempt.supersededBy === 'review_revision') {
        rounds.set(attempt.stage.stage, (rounds.get(attempt.stage.stage) ?? 0) + 1)
      }
    }
  }

  const byRepository = new Map<string, { runs: number; passed: number; denials: number }>()
  for (const run of runs) {
    const entry = byRepository.get(run.repositoryName) ?? { runs: 0, passed: 0, denials: 0 }
    entry.runs++
    if (run.status === 'passed') entry.passed++
    entry.denials += stagesAndAttempts(run).reduce((sum, stage) => sum + stage.denials.length, 0)
    byRepository.set(run.repositoryName, entry)
  }

  return {
    windowDays,
    generatedAt: now.toISOString(),
    runs: {
      total: runs.length,
      byStatus: Object.fromEntries(tally(runs.map((run) => run.status))),
      meanMinutes: round(mean(durations)),
      meanRepairs: round(mean(runs.map((run) => run.repairs.length))),
    },
    denials: tally(denials).map(([ruleId, count]) => ({ ruleId, count })),
    escalations: tally(escalations).map(([reason, count]) => ({ reason, count })),
    reviewTurnaround: {
      decided: decided.length,
      waiting,
      meanMinutes: round(mean(turnarounds)),
      maxMinutes: round(turnarounds.length ? Math.max(...turnarounds) : null),
    },
    autoReview: verdicts,
    usage: {
      reportedRuns: reported.length,
      unreportedRuns: runs.length - reported.length,
      totalTokens: spent,
      meanTokensPerRun: reported.length ? Math.round(spent / reported.length) : null,
      reworkShare: spent > 0 ? Math.round((reworkSpent / spent) * 1000) / 1000 : null,
      cost: Math.round(reported.reduce((sum, summary) => sum + summary.total.cost, 0) * 10_000) / 10_000,
      byStage: [...stageTokens.entries()]
        .map(([stage, tokens]) => ({ stage, tokens }))
        .sort((a, b) => b.tokens - a.tokens),
      reworkRounds: [...rounds.entries()]
        .map(([stage, count]) => ({ stage, rounds: count }))
        .sort((a, b) => b.rounds - a.rounds),
      scopes: tally(runs.map((run) => run.scope?.intent ?? 'unrecorded')).map(([intent, count]) => ({
        intent,
        runs: count,
      })),
    },
    repositories: [...byRepository.entries()]
      .map(([name, value]) => ({ name, ...value }))
      .sort((a, b) => b.runs - a.runs),
    daily: [...days.values()],
    previous: {
      runs: earlier.length,
      passed: earlier.filter((run) => run.status === 'passed').length,
      finished: earlier.filter((run) => run.status === 'passed' || FAILED_STATUSES.includes(run.status))
        .length,
    },
  }
}
