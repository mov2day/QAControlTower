import type { AutoReview, Binding, EscalationReason, Run, Stage, TowerState, Usage } from '../src/types.js'
import type { AuditInput } from './audit.js'
import {
  asksWhenExhausted,
  buildReviewPrompt,
  citedPaths,
  decideVerdict,
  makingNoProgress,
  nextReviewAction,
  parseVerdict,
  roundsFor,
  stageChecks,
} from './auto-review.js'
import { REVIEWER_ID } from './catalog.js'
import type { Runtimes } from './runtime/registry.js'
import {
  archiveAttempt,
  freshStage,
  missingInRepo,
  planTextOf,
  STAGE_TITLES,
  type SessionRegistry,
} from './run-logic.js'
import type { StateStore } from './store.js'

/** What the reviewer needs from the orchestrator that owns the run. */
export interface ReviewHost {
  store: StateStore<TowerState>
  /** Runs a mutation, recording the trace events it produces once it is stored. */
  transact<R>(durable: boolean, mutator: (state: TowerState) => R): Promise<R>
  runtimes: Runtimes
  sessions: SessionRegistry
  cancelled: Set<string>
  currentRun(runId: string): Run | null
  escalate(
    runId: string,
    binding: Binding,
    stage: Stage,
    reason: EscalationReason,
    detail: string,
  ): Promise<void>
  audit(
    state: TowerState,
    input: AuditInput,
    trace?: {
      category: 'review'
      status: 'info' | 'allowed' | 'denied'
      attemptId?: string | null
      sessionId?: string | null
      agentId?: string | null
      payload?: Record<string, unknown>
    },
  ): void
}

export class StageReviewer {
  constructor(private readonly host: ReviewHost) {}

  /** Records that a stage went forward without a model review, and why, so the skip is never silent. */
  private async skip(
    runId: string,
    stage: Stage,
    binding: Binding,
    attemptId: string | null,
    checks: AutoReview['checks'],
  ) {
    const record: AutoReview = {
      round: 1,
      at: new Date().toISOString(),
      model: null,
      verdict: 'pass',
      findings: [],
      feedback: 'No model review: this stage is set to skip review when every automated check passes.',
      checks,
      sessionId: null,
      skipped: true,
    }
    await this.host.transact(false, (state) => {
      const target = state.runs.find((entry) => entry.id === runId)
      if (!target) return
      target.stages = target.stages.map((entry) =>
        entry.stage === stage ? { ...entry, autoReviews: [...(entry.autoReviews ?? []), record] } : entry,
      )
      this.host.audit(
        state,
        {
          kind: 'approval',
          title: `${STAGE_TITLES[stage]} auto-review #1: skipped`,
          detail: `Not reviewed by a model: ${checks.length} automated check(s) passed, nothing was denied or flagged, and this stage is set to skip review when clean.`,
          bindingId: binding.id,
          runId,
          stage,
          policyVersion: binding.policyVersion,
          ruleId: 'REVIEW-SKIPPED',
        },
        {
          category: 'review',
          status: 'allowed',
          attemptId,
          agentId: REVIEWER_ID,
          payload: { round: 1, verdict: 'pass', skipped: true, checks: checks.length },
        },
      )
    })
  }

  /**
   * Independent review of one stage on the Reviewer's own model. Automated checks run first
   * and a failed blocking check forces rework regardless of the model's verdict.
   */
  async review(
    runId: string,
    stage: Stage,
    binding: Binding,
  ): Promise<'pass' | 'rework' | 'escalated' | 'aborted'> {
    const run = this.host.currentRun(runId)
    const stageRun = run?.stages.find((entry) => entry.stage === stage)
    const reviewer = binding.agents.find((agent) => agent.id === REVIEWER_ID)
    if (!run || !stageRun) return 'aborted'
    if (!reviewer?.model) {
      await this.host.escalate(runId, binding, stage, 'review_failed', 'No reviewer model is configured.')
      return 'escalated'
    }

    const planText = planTextOf(run)
    const executer = binding.agents.find((agent) => agent.stage === 'execute')
    const checks = stageChecks({
      stage,
      output: stageRun.output,
      changedFiles: stageRun.changedFiles ?? [],
      missingCitedFiles:
        stage === 'research' ? await missingInRepo(binding.repositoryPath, citedPaths(stageRun.output)) : [],
      planText,
      executerCommands: executer?.authority.bash.allow ?? [],
      fetchedUrls: stageRun.fetchedUrls ?? [],
    })
    const round = (stageRun.autoReviews ?? []).length + 1
    const clean =
      round === 1 &&
      checks.length > 0 &&
      checks.every((check) => check.passed) &&
      stageRun.denials.length === 0 &&
      stageRun.flags.length === 0
    if (clean && (binding.budgets.skipReviewWhenClean ?? []).includes(stage as 'research' | 'plan')) {
      await this.skip(runId, stage, binding, stageRun.attemptId ?? null, checks)
      return 'pass'
    }
    const previousFindings = stageRun.autoReviews?.at(-1)?.findings ?? []
    const prompt = buildReviewPrompt({
      task: run.task,
      stage,
      output: stageRun.output,
      diff: stageRun.diff,
      planText,
      commands: stageRun.commands,
      denials: stageRun.denials,
      flags: stageRun.flags,
      checks,
      round,
      previousFindings,
    })

    let parsed: ReturnType<typeof parseVerdict> = null
    let sessionId: string | null = null
    let usage: Usage | undefined
    const observedModels = new Set<string>()
    try {
      const driver = this.host.runtimes.forBinding(binding).driver
      const repositoryPath = binding.repositoryPath
      const session = await driver.createSession(
        repositoryPath,
        `Review ${STAGE_TITLES[stage]} #${round} — ${run.id}`,
      )
      sessionId = session.id
      this.host.sessions.set(session.id, {
        runId,
        agentId: REVIEWER_ID,
        stage,
        bindingId: binding.id,
        attemptId: stageRun.attemptId ?? null,
      })
      const timer = setTimeout(
        () => void driver.abort(repositoryPath, session.id),
        Math.max(1, binding.budgets.maxRunMinutes) * 60_000,
      )
      try {
        const reply = await driver.prompt(repositoryPath, session.id, {
          agent: REVIEWER_ID,
          text: prompt,
          model: reviewer.model,
        })
        if (reply.observedModel) observedModels.add(reply.observedModel)
        parsed = parseVerdict(reply.text)
        // One reminder only: a reviewer that cannot follow the format is a human's problem.
        if (!parsed) {
          const reminder = await driver.prompt(repositoryPath, session.id, {
            agent: REVIEWER_ID,
            text: 'Your reply was not a valid verdict. Reply with ONLY the JSON object described above.',
            model: reviewer.model,
          })
          if (reminder.observedModel) observedModels.add(reminder.observedModel)
          parsed = parseVerdict(reminder.text)
        }
        usage = await driver.usage(repositoryPath, session.id)
      } finally {
        clearTimeout(timer)
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      await this.host.escalate(runId, binding, stage, 'review_failed', `Reviewer could not run: ${detail}`)
      return 'escalated'
    }
    if (this.host.cancelled.has(runId)) return 'aborted'
    if (!parsed) {
      await this.host.escalate(
        runId,
        binding,
        stage,
        'review_failed',
        'The reviewer did not return a valid verdict.',
      )
      return 'escalated'
    }

    const decided = decideVerdict(parsed, checks, previousFindings)
    const noProgress = decided.verdict !== 'pass' && makingNoProgress(decided.findings, previousFindings)
    const record: AutoReview = {
      round,
      at: new Date().toISOString(),
      model: reviewer.model,
      ...(observedModels.size > 0 ? { observedModels: [...observedModels] } : {}),
      verdict: decided.verdict,
      findings: decided.findings,
      feedback: decided.feedback,
      checks,
      sessionId,
      ...(usage ? { usage } : {}),
      ...(decided.downgraded ? { downgraded: decided.downgraded } : {}),
      ...(noProgress ? { noProgress: true } : {}),
    }
    const maxRounds = roundsFor(binding.budgets, stage)
    const reworks = [...(stageRun.autoReviews ?? []), record].filter(
      (entry) => entry.verdict !== 'pass',
    ).length
    const humanGate = binding.pipeline.find((gate) => gate.stage === stage)?.review === 'blocking'
    const asksPerson = asksWhenExhausted(binding.budgets, humanGate)
    const action = nextReviewAction(decided.verdict, reworks, maxRounds, asksPerson, noProgress)

    await this.host.transact(false, (state) => {
      const target = state.runs.find((entry) => entry.id === runId)
      if (!target) return
      if (action === 'rework') archiveAttempt(target, stage, 'review_revision')
      target.stages = target.stages.map((entry) => {
        if (entry.stage !== stage) return entry
        const reviews = [...(entry.autoReviews ?? []), record]
        return action === 'rework'
          ? { ...freshStage(entry), autoReviews: reviews }
          : { ...entry, autoReviews: reviews }
      })
      const different = [...observedModels].filter((model) => model !== reviewer.model)
      if (reviewer.model && different.length > 0) {
        this.host.audit(state, {
          kind: 'model-mismatch',
          title: `${STAGE_TITLES[stage]} review model differs from request`,
          detail: `Requested ${reviewer.model}; the runtime reported ${different.join(', ')}.`,
          bindingId: binding.id,
          runId,
          stage,
          policyVersion: binding.policyVersion,
          ruleId: null,
          attemptId: stageRun.attemptId ?? undefined,
        })
      }
      this.host.audit(
        state,
        {
          kind: decided.verdict === 'pass' ? 'approval' : 'review',
          title: `${STAGE_TITLES[stage]} auto-review #${round}: ${decided.verdict}`,
          detail:
            action === 'rework'
              ? `Rework ${reworks} of ${maxRounds}. ${decided.feedback}`.trim()
              : action === 'continue'
                ? `${noProgress ? 'The same blocking findings came back, so another round cannot help' : 'Rework budget used'}; continuing with open findings passed to the next stage. ${decided.feedback}`.trim()
                : decided.feedback || `${decided.findings.length} finding(s).`,
          bindingId: binding.id,
          runId,
          stage,
          policyVersion: binding.policyVersion,
          ruleId: null,
        },
        {
          category: 'review',
          status: decided.verdict === 'pass' ? 'allowed' : 'info',
          attemptId: stageRun.attemptId ?? null,
          sessionId,
          agentId: REVIEWER_ID,
          payload: {
            round,
            verdict: decided.verdict,
            action,
            findings: decided.findings.length,
            maxRounds,
            downgraded: decided.downgraded ?? 0,
            noProgress,
            ...(usage && usage.reportedMessages > 0 ? { usage } : {}),
          },
        },
      )
    })

    if (action === 'pass' || action === 'continue') return 'pass'
    if (action === 'rework') return 'rework'
    await this.host.escalate(
      runId,
      binding,
      stage,
      'review_rounds_exhausted',
      noProgress
        ? `The same blocking findings came back after rework, so the stage is not improving: ${decided.feedback}`
        : `Still not passing after ${maxRounds} rework round(s): ${decided.feedback}`,
    )
    return 'escalated'
  }
}
