import type { AutoReview, Binding, EscalationReason, Run, Stage, TowerState } from '../src/types.js'
import type { AuditInput } from './audit.js'
import {
  buildReviewPrompt,
  citedPaths,
  decideVerdict,
  nextReviewAction,
  parseVerdict,
  stageChecks,
} from './auto-review.js'
import { REVIEWER_ID } from './catalog.js'
import { textOf, type InstancePool } from './opencode-server.js'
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
  pool: InstancePool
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
    })

    let parsed: ReturnType<typeof parseVerdict> = null
    let sessionId: string | null = null
    try {
      const instance = await this.host.pool.get(binding.repositoryPath)
      const session = await instance.createSession(`Review ${STAGE_TITLES[stage]} #${round} — ${run.id}`)
      sessionId = session.id
      this.host.sessions.set(session.id, {
        runId,
        agentId: REVIEWER_ID,
        stage,
        bindingId: binding.id,
        attemptId: stageRun.attemptId ?? null,
      })
      const timer = setTimeout(
        () => void instance.abort(session.id),
        Math.max(1, binding.budgets.maxRunMinutes) * 60_000,
      )
      try {
        parsed = parseVerdict(textOf(await instance.prompt(session.id, REVIEWER_ID, prompt, reviewer.model)))
        // One reminder only: a reviewer that cannot follow the format is a human's problem.
        if (!parsed) {
          parsed = parseVerdict(
            textOf(
              await instance.prompt(
                session.id,
                REVIEWER_ID,
                'Your reply was not a valid verdict. Reply with ONLY the JSON object described above.',
                reviewer.model,
              ),
            ),
          )
        }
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

    const decided = decideVerdict(parsed, checks)
    const record: AutoReview = {
      round,
      at: new Date().toISOString(),
      model: reviewer.model,
      verdict: decided.verdict,
      findings: decided.findings,
      feedback: decided.feedback,
      checks,
      sessionId,
    }
    const maxRounds = binding.budgets.maxReviewRounds ?? 2
    const reworks = [...(stageRun.autoReviews ?? []), record].filter(
      (entry) => entry.verdict !== 'pass',
    ).length
    const humanGate = binding.pipeline.find((gate) => gate.stage === stage)?.review === 'blocking'
    const action = nextReviewAction(decided.verdict, reworks, maxRounds, humanGate)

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
      this.host.audit(
        state,
        {
          kind: decided.verdict === 'pass' ? 'approval' : 'review',
          title: `${STAGE_TITLES[stage]} auto-review #${round}: ${decided.verdict}`,
          detail:
            action === 'rework'
              ? `Rework ${reworks} of ${maxRounds}. ${decided.feedback}`.trim()
              : action === 'continue'
                ? `Rework budget used; continuing with open findings passed to the next stage. ${decided.feedback}`.trim()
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
          payload: { round, verdict: decided.verdict, action, findings: decided.findings.length },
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
      `Still not passing after ${maxRounds} rework round(s): ${decided.feedback}`,
    )
    return 'escalated'
  }
}
