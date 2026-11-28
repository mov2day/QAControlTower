import { publishedBinding } from './org-policy.js'
import { deriveProposals, memorySection as memorySectionOf, type RepoMemory } from './repo-memory.js'
import { randomUUID } from 'node:crypto'
import type {
  AuditKind,
  Binding,
  ControlAction,
  ControlRequest,
  DenialRecord,
  EscalationReason,
  Run,
  RunScope,
  ScopeIntent,
  Stage,
  StageRun,
  TowerState,
} from '../src/types.js'
import { appendAudit, type AuditInput } from './audit.js'
import { StageReviewer } from './stage-review.js'
import { hasExplicitScopeCeiling, selectStages } from './stage-scope.js'
import { summarizeRunUsage } from './usage.js'
import {
  archiveAttempt,
  assessExecution,
  buildRunSnapshot,
  composeStageContext,
  freshStage,
  planTextOf,
  STAGE_TITLES,
  SessionRegistry,
  type SessionOwner,
} from './run-logic.js'
import {
  ControlError,
  checkRevision,
  complete,
  controlOf,
  reachPause,
  record,
  replayOf,
  requestPause,
  requestResume,
  requestStop,
  type ControlContext,
  type ResumeEnvironment,
} from './run-control.js'
import type { SessionLinks } from './session-links.js'
import type { TowerTraceInput, TraceRepository } from './trace-repo.js'
import { StorageError, type StateStore } from './store.js'
import type { Runtimes } from './runtime/registry.js'
import { isActiveRun } from '../src/types.js'
import { DEFAULT_REVIEW_POLICY, classifyChanges, toRepoPath } from './review-policy.js'

interface AuditTrace {
  category: TowerTraceInput['category']
  status: TowerTraceInput['status']
  summary?: string
  attemptId?: string | null
  sessionId?: string | null
  agentId?: string | null
  payload?: Record<string, unknown>
}

export interface ControlOptions {
  requestId?: string
  actorId?: string | null
  actorRole?: string | null
  expectedRevision?: number | null
  /** The attempt the operator was looking at; a decision about a superseded attempt is refused. */
  attemptId?: string | null
}

export interface ControlOutcome {
  run: Run
  request: ControlRequest
  /** True when this was a retry of a request already handled. */
  replay: boolean
}

export { assessExecution, planTextOf }
export type { SessionOwner }

/** A binding as its runs see it: the published configuration, with revocation still live. */
const publishedOf = (state: TowerState, bindingId: string): Binding | null => {
  const live = state.bindings.find((entry) => entry.id === bindingId)
  return live ? publishedBinding(live) : null
}

/**
 * The stages a task would run, decided the same way at launch, when queuing, and for the preview beside
 * "Start run". `blocked` is set when the request's ceiling leaves nothing it may run.
 */
export function resolveRunScope(binding: Binding, task: string, scopeOverride?: ScopeIntent): RunScope {
  const enabledStages = binding.pipeline.filter((gate) => gate.enabled).map((gate) => gate.stage)
  const selected = selectStages(task, enabledStages, scopeOverride)
  // A triage pipeline exists to run the tests and classify the result, so an "investigate why"
  // request is not narrowed to research the way it would be on a change pipeline.
  if (
    binding.budgets.onTestFailure === 'report' &&
    !scopeOverride &&
    selected.intent === 'analysis' &&
    !selected.blocked &&
    !hasExplicitScopeCeiling(task) &&
    enabledStages.includes('execute') &&
    enabledStages.every((stage) => ['research', 'execute', 'verify'].includes(stage))
  ) {
    return {
      ...selected,
      intent: 'change',
      stages: enabledStages,
      skipped: [],
      source: 'default',
      reason: 'This repository investigates failures, so every enabled stage runs.',
      blocked: undefined,
    }
  }
  return selected
}

export class Orchestrator {
  /** Lets the in-repo plugin resolve which governed agent owns a live session. */
  private readonly sessions: SessionRegistry
  private readonly inspector: { links: SessionLinks; trace: TraceRepository } | null
  private readonly memory: RepoMemory | null
  private readonly cancelled = new Set<string>()

  private readonly stageReviewer: StageReviewer

  constructor(
    private readonly store: StateStore<TowerState>,
    private readonly runtimes: Runtimes,
    inspector: { links: SessionLinks; trace: TraceRepository } | null = null,
    memory: RepoMemory | null = null,
  ) {
    this.inspector = inspector
    this.memory = memory
    this.sessions = new SessionRegistry(inspector?.links ?? null, (sessionId, owner) => {
      if (!inspector || !owner.bindingId) return
      try {
        inspector.trace.adopt(sessionId, owner.bindingId, owner.runId, owner.attemptId ?? null)
      } catch (error) {
        console.error('[orchestrator] could not adopt earlier events:', error)
      }
    })
    this.stageReviewer = new StageReviewer({
      store,
      transact: (durable, mutator) => this.tx(durable, mutator),
      runtimes,
      sessions: this.sessions,
      cancelled: this.cancelled,
      currentRun: (runId) => this.currentRun(runId),
      escalate: (runId, binding, stage, reason, detail) =>
        this.escalate(runId, binding, stage, reason, detail),
      audit: (state, input) => this.audit(state, input),
    })
  }

  /**
   * Which governed agent owns a session. When the caller is a plugin, pass its authenticated
   * binding: a session linked to a different binding is reported as unknown, never disclosed.
   */
  ownerOf(sessionId: string, bindingId?: string): SessionOwner | null {
    const owner = this.sessions.get(sessionId) ?? null
    if (owner && bindingId && owner.bindingId && owner.bindingId !== bindingId) return null
    return owner
  }

  /**
   * Records a lifecycle event in the run trace. Capture problems must never stop a run, so a failure
   * is logged and shows up as a gap in coverage rather than as an exception.
   */
  private trace(input: TowerTraceInput): void {
    try {
      this.inspector?.trace.recordTower(input)
    } catch (error) {
      console.error('[orchestrator] could not record a trace event:', error)
    }
  }

  /** Trace events from the mutation in flight; flushed only once its write has succeeded. */
  private collecting: TowerTraceInput[] | null = null

  private audit(state: TowerState, input: AuditInput, trace?: AuditTrace): void {
    appendAudit(state, { actor: 'system', ...input })
    if (trace && this.collecting) {
      this.collecting.push({
        category: trace.category,
        status: trace.status,
        summary: trace.summary ?? input.title,
        bindingId: input.bindingId,
        runId: input.runId,
        attemptId: trace.attemptId ?? null,
        sessionId: trace.sessionId ?? null,
        agentId: trace.agentId ?? null,
        ruleId: input.ruleId,
        payload: trace.payload,
      })
    }
  }

  /** Runs a state mutation and records the trace events it produced only if it was stored. */
  private async tx<R>(durable: boolean, mutator: (state: TowerState) => R): Promise<R> {
    const events: TowerTraceInput[] = []
    const wrapped = (state: TowerState) => {
      this.collecting = events
      try {
        return mutator(state)
      } finally {
        this.collecting = null
      }
    }
    const result = await (durable ? this.store.commit(wrapped) : this.store.update(wrapped))
    for (const event of events) this.trace(event)
    return result
  }

  async startRun(
    binding: Binding,
    task: string,
    actor = 'system',
    scopeOverride?: ScopeIntent,
  ): Promise<Run> {
    const enabled = binding.pipeline.filter((gate) => gate.enabled)
    const scope = resolveRunScope(binding, task, scopeOverride)
    if (scope.blocked) throw new ControlError(scope.blocked, 409, 'scope_blocked')
    const stages: StageRun[] = enabled
      .filter((gate) => scope.stages.includes(gate.stage))
      .map((gate) => ({
        stage: gate.stage,
        agentId: gate.agentId,
        status: 'pending',
        sessionId: null,
        startedAt: null,
        endedAt: null,
        output: '',
        diff: '',
        denials: [],
        commands: [],
        flags: [],
        changedFiles: [],
        autoReviews: [],
        review: null,
        error: null,
      }))

    // What the runtime is, here and now. Describing it must never stop a run; a gap is recorded instead.
    let launch: Run['launch']
    let launchError: string | null = null
    try {
      launch = await this.runtimes
        .forBinding(binding)
        .introspection.launchContext(binding.repositoryPath, 'tower')
    } catch (error) {
      launchError = error instanceof Error ? error.message : String(error)
    }

    const run: Run = {
      id: `run_${randomUUID().slice(0, 10)}`,
      bindingId: binding.id,
      repositoryPath: binding.repositoryPath,
      repositoryName: binding.repositoryName,
      policyVersion: binding.policyVersion,
      task,
      status: 'running',
      stages,
      scope,
      snapshot: buildRunSnapshot(binding),
      ...(launch ? { launch } : {}),
      control: { revision: 0, pause: 'none', requests: [] },
      attempts: [],
      repairs: [],
      escalation: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
    }

    // The run is only accepted once it is durably recorded; otherwise nothing is dispatched.
    await this.tx(true, (state) => {
      // Runs edit the repository's working tree, so two at once would mix their changes and evidence.
      const busy = state.runs.find(
        (entry) => entry.repositoryPath === binding.repositoryPath && isActiveRun(entry),
      )
      if (busy) {
        throw new ControlError(
          `Run ${busy.id} is still ${busy.status.replace(/_/g, ' ')} in this repository. Finish or stop it before starting another.`,
          409,
          'run_active',
        )
      }
      state.runs.unshift(run)
      this.audit(
        state,
        {
          kind: 'system',
          actor,
          title: 'Run accepted',
          detail: task,
          bindingId: binding.id,
          runId: run.id,
          stage: null,
          policyVersion: binding.policyVersion,
          ruleId: null,
        },
        { category: 'run', status: 'started', payload: { snapshotHash: run.snapshot?.hash ?? null, actor } },
      )
      if (launchError) {
        this.audit(state, {
          kind: 'system',
          actor,
          title: 'Launch context unavailable',
          detail: `The runtime could not be described for this run: ${launchError}`,
          bindingId: binding.id,
          runId: run.id,
          stage: null,
          policyVersion: binding.policyVersion,
          ruleId: null,
        })
      }
      this.audit(
        state,
        {
          kind: 'scope',
          actor,
          title: `Stages selected: ${scope.stages.join(', ')}`,
          detail:
            `${scope.reason} Intent: ${scope.intent} (${scope.source}).` +
            (scope.skipped.length > 0 ? ` Not needed: ${scope.skipped.join(', ')}.` : ''),
          bindingId: binding.id,
          runId: run.id,
          stage: null,
          policyVersion: binding.policyVersion,
          ruleId: null,
        },
        {
          category: 'run',
          status: 'info',
          payload: {
            kind: 'scope',
            intent: scope.intent,
            source: scope.source,
            stages: scope.stages,
            skipped: scope.skipped,
            matched: scope.matched,
          },
        },
      )
    })

    void this.advance(run.id).catch((error) => {
      console.error(`[orchestrator] run ${run.id} aborted:`, error)
    })
    return run
  }

  private currentRun(runId: string): Run | null {
    return this.store.get().runs.find((run) => run.id === runId) ?? null
  }

  private bindingOf(run: Run): Binding | null {
    const live = this.store.get().bindings.find((binding) => binding.id === run.bindingId)
    return live ? publishedBinding(live) : null
  }

  /**
   * The safe boundary checked before any stage, repair or reviewer revision starts: honours a pause,
   * a stop, a revocation, a policy republished mid-run, and degraded storage.
   */
  private async boundary(runId: string): Promise<{ run: Run; binding: Binding } | null> {
    const run = this.currentRun(runId)
    if (!run) return null
    if (run.status !== 'running' && run.status !== 'pause_requested') return null
    const binding = this.bindingOf(run)
    if (!binding) return null

    if (binding.status === 'revoked') {
      await this.finish(runId, 'cancelled', 'Binding was revoked.')
      return null
    }
    if (run.snapshot && binding.policyVersion !== run.snapshot.policyVersion) {
      await this.finish(
        runId,
        'cancelled',
        `Policy was republished (v${run.snapshot.policyVersion} to v${binding.policyVersion}) during the run, so it stopped at a stage boundary. Start a new run under the new policy.`,
      )
      return null
    }
    if (run.status === 'pause_requested') {
      await this.holdAt(runId, `before ${this.nextStageLabel(run)}`)
      return null
    }
    if (this.store.health().degraded) {
      await this.holdAt(
        runId,
        'automatically because storage is degraded and evidence could not be kept durably',
        true,
      )
      return null
    }
    return { run, binding }
  }

  private nextStageLabel(run: Run): string {
    const next = run.stages.find((stage) => stage.status === 'pending')
    return next ? STAGE_TITLES[next.stage] : 'completion'
  }

  /** Moves a run to `paused` at a boundary and completes the pause request that asked for it. */
  private async holdAt(runId: string, boundary: string, automatic = false) {
    await this.tx(false, (state) => {
      const target = state.runs.find((entry) => entry.id === runId)
      if (!target || (target.status !== 'running' && target.status !== 'pause_requested')) return
      if (automatic) {
        const ctx: ControlContext = {
          requestId: `auto-${randomUUID().slice(0, 8)}`,
          actor: 'system',
          reason: 'Storage degraded',
        }
        const from = target.status
        target.status = 'paused'
        controlOf(target).pause = 'held'
        record(target, 'pause', ctx, from, `Paused ${boundary}.`)
      } else {
        reachPause(target, boundary)
      }
      this.audit(
        state,
        {
          kind: 'system',
          title: 'Run paused',
          detail: `Paused ${boundary}. Nothing new starts until it is resumed.`,
          bindingId: target.bindingId,
          runId,
          stage: null,
          policyVersion: target.policyVersion,
          ruleId: 'CONTROL-PAUSED',
          correlationId: controlOf(target).requests.at(-1)?.requestId,
        },
        { category: 'control', status: 'completed', summary: `Paused ${boundary}` },
      )
    })
  }

  /** Runs stages until the pipeline completes, fails, or reaches a blocking gate. */
  async advance(runId: string): Promise<void> {
    for (;;) {
      const here = await this.boundary(runId)
      if (!here) return
      const { run, binding } = here

      const next = run.stages.find((stage) => stage.status === 'pending')
      if (!next) {
        await this.finish(runId, 'passed', 'All stages completed.')
        return
      }

      const gate = binding.pipeline.find((entry) => entry.stage === next.stage)
      const ok = await this.runStage(runId, next.stage, binding)
      if (!ok) return
      if (await this.budgetStop(runId, binding, next.stage)) return

      if (next.stage === 'execute') {
        const outcome = await this.afterExecute(runId, binding)
        if (outcome === 'repair') continue
        if (outcome === 'escalated') return
      }

      // A human sees suspected injection before any model reviews content it may have tainted.
      const injected = (
        this.currentRun(runId)?.stages.find((entry) => entry.stage === next.stage)?.flags ?? []
      ).filter((flag) => flag.kind === 'injection_suspected')
      if (injected.length > 0) {
        await this.escalate(
          runId,
          binding,
          next.stage,
          'injection_suspected',
          injected.map((flag) => `${flag.file}: ${flag.detail}`).join(' | '),
        )
        return
      }

      if (gate?.autoReview !== false) {
        const reviewed = await this.stageReviewer.review(runId, next.stage, binding)
        if (reviewed !== 'pass' && reviewed !== 'rework') return
        // A rework would spend more: stop here if the run has already used its token budget.
        if (await this.budgetStop(runId, binding, next.stage)) return
        if (reviewed === 'rework') continue
      }

      const flags = this.currentRun(runId)?.stages.find((entry) => entry.stage === next.stage)?.flags ?? []
      if (flags.length > 0) {
        await this.escalate(
          runId,
          binding,
          next.stage,
          flags[0].kind,
          flags.map((flag) => `${flag.file}: ${flag.detail}`).join(' | '),
        )
        return
      }

      if (gate?.review === 'blocking') {
        await this.tx(false, (state) => {
          const target = state.runs.find((entry) => entry.id === runId)
          if (!target) return
          const stage = target.stages.find((entry) => entry.stage === next.stage)
          if (stage) stage.status = 'awaiting_review'
          this.enterGate(target)
          this.audit(
            state,
            {
              kind: 'review',
              title: `${STAGE_TITLES[next.stage]} awaiting human review`,
              detail: 'The pipeline is paused until a reviewer approves or rejects this stage.',
              bindingId: binding.id,
              runId,
              stage: next.stage,
              policyVersion: binding.policyVersion,
              ruleId: null,
            },
            { category: 'review', status: 'info', attemptId: stage?.attemptId ?? null },
          )
        })
        return
      }
    }
  }

  /**
   * Holds the run for a person once it has used its token budget, and records a warning the first time it
   * passes 80%. Only runtime-reported usage counts, so a runtime that reports none never trips it.
   */
  private async budgetStop(runId: string, binding: Binding, stage: Stage): Promise<boolean> {
    const limit = binding.budgets.maxRunTokens
    const run = this.currentRun(runId)
    if (!limit || !run) return false
    const summary = summarizeRunUsage(run)
    const used = summary.totalTokens
    if (used >= limit) {
      const share = Math.round((summary.reworkShare ?? 0) * 100)
      await this.tx(false, (state) => {
        this.audit(
          state,
          {
            kind: 'budget',
            title: 'Token budget reached',
            detail: `${used} of ${limit} tokens used (${share}% on rework and re-review). The run is held for a person.`,
            bindingId: binding.id,
            runId,
            stage,
            policyVersion: binding.policyVersion,
            ruleId: null,
          },
          { category: 'usage', status: 'denied', payload: { used, limit, reworkShare: summary.reworkShare } },
        )
      })
      await this.escalate(
        runId,
        binding,
        stage,
        'token_budget_exhausted',
        `Used ${used} of ${limit} tokens; ${share}% went on rework and re-review.`,
      )
      return true
    }
    if (used >= limit * 0.8 && !run.budgetWarnedAt) {
      await this.tx(false, (state) => {
        const target = state.runs.find((entry) => entry.id === runId)
        if (target) target.budgetWarnedAt = new Date().toISOString()
        this.audit(
          state,
          {
            kind: 'budget',
            title: 'Token budget 80% used',
            detail: `${used} of ${limit} tokens used so far.`,
            bindingId: binding.id,
            runId,
            stage,
            policyVersion: binding.policyVersion,
            ruleId: null,
          },
          { category: 'usage', status: 'info', payload: { used, limit } },
        )
      })
    }
    return false
  }

  /** A review gate keeps an operator pause in force: the hold is recorded, not lost to the new status. */
  private enterGate(target: Run) {
    if (target.status === 'cancelling') return
    const control = controlOf(target)
    if (control.pause === 'requested') {
      control.pause = 'held'
      control.revision += 1
      complete(
        target,
        'pause',
        'A review gate was reached first; the hold is retained and approval will not resume the run.',
      )
    }
    target.status = 'awaiting_review'
  }

  private async escalate(
    runId: string,
    binding: Binding,
    stage: Stage,
    reason: EscalationReason,
    detail: string,
  ) {
    await this.tx(false, (state) => {
      const target = state.runs.find((entry) => entry.id === runId)
      if (!target) return
      const current = target.stages.find((entry) => entry.stage === stage)
      if (current) current.status = 'awaiting_review'
      this.enterGate(target)
      target.escalation = { reason, stage, detail, at: new Date().toISOString() }
      this.audit(
        state,
        {
          kind: 'review',
          title: `Escalated for human review: ${reason.replace(/_/g, ' ')}`,
          detail,
          bindingId: binding.id,
          runId,
          stage,
          policyVersion: binding.policyVersion,
          ruleId: null,
        },
        { category: 'review', status: 'info', attemptId: current?.attemptId ?? null, payload: { reason } },
      )
    })
  }

  /** Sends a failing run back to Implement, or pauses it for a human when that is no longer allowed. */
  private async afterExecute(runId: string, binding: Binding): Promise<'pass' | 'repair' | 'escalated'> {
    const run = this.currentRun(runId)
    const execute = run?.stages.find((entry) => entry.stage === 'execute')
    if (!run || !execute) return 'pass'
    const canRepair = run.stages.some((entry) => entry.stage === 'implement')
    const verdict = assessExecution(
      execute.commands,
      run.repairs.length,
      binding.budgets.maxRepairAttempts,
      canRepair,
      binding.budgets.onTestFailure,
    )
    if (verdict.kind === 'pass') return 'pass'
    if (verdict.kind === 'escalate') {
      await this.escalate(runId, binding, 'execute', verdict.reason, verdict.detail)
      return 'escalated'
    }

    if (binding.governance?.repairAuthorization === 'human') {
      // The failure stays exactly as it is; a person decides whether another attempt is worth running.
      await this.escalate(
        runId,
        binding,
        'execute',
        'repair_authorization',
        `Failing: ${verdict.failed.map((command) => `"${command.command}" (exit ${command.exit ?? 'unknown'})`).join(', ')}. An owner or admin must authorize repair attempt ${run.repairs.length + 1} of ${binding.budgets.maxRepairAttempts}.`,
      )
      return 'escalated'
    }

    await this.tx(false, (state) => {
      const target = state.runs.find((entry) => entry.id === runId)
      if (!target) return
      this.applyRepair(state, target, binding, verdict.failed)
    })
    return 'repair'
  }

  /** Records the failure, preserves the superseded attempts and resets Implement and Execute for another try. */
  private applyRepair(
    state: TowerState,
    target: Run,
    binding: Binding,
    failed: Run['repairs'][number]['failedCommands'],
    authorizedBy?: string,
  ) {
    const implement = target.stages.find((entry) => entry.stage === 'implement')
    target.repairs.push({
      attempt: target.repairs.length + 1,
      at: new Date().toISOString(),
      failedCommands: failed,
      implementDiff: implement?.diff ?? '',
      implementReview: implement?.review ?? null,
    })
    for (const name of ['implement', 'execute'] as const) archiveAttempt(target, name, 'repair')
    target.stages = target.stages.map((entry) =>
      entry.stage === 'implement' || entry.stage === 'execute' ? freshStage(entry) : entry,
    )
    this.audit(
      state,
      {
        kind: 'system',
        title: `Repair attempt ${target.repairs.length} of ${binding.budgets.maxRepairAttempts}`,
        detail: `Failing: ${failed.map((command) => command.command).join(', ')}${authorizedBy ? `. Authorized by ${authorizedBy}.` : ''}`,
        bindingId: binding.id,
        runId: target.id,
        stage: 'implement',
        policyVersion: binding.policyVersion,
        ruleId: null,
      },
      {
        category: 'stage',
        status: 'info',
        payload: {
          cause: 'repair',
          authorizedBy: authorizedBy ?? 'automatic',
          failed: failed.map((c) => ({ command: c.command, exit: c.exit })),
        },
      },
    )
  }

  private async runStage(runId: string, stage: Stage, binding: Binding): Promise<boolean> {
    const run = this.currentRun(runId)
    if (!run) return false
    const stageRun = run.stages.find((entry) => entry.stage === stage)
    if (!stageRun) return false
    const agent = binding.agents.find((entry) => entry.id === stageRun.agentId)
    const requestedModel = agent?.model ?? binding.defaultModel

    const attemptId = `att_${randomUUID().slice(0, 10)}`
    try {
      await this.store.commit((state) => {
        const target = state.runs.find((entry) => entry.id === runId)
        const current = target?.stages.find((entry) => entry.stage === stage)
        if (current) {
          current.status = 'running'
          current.attemptId = attemptId
          current.startedAt = new Date().toISOString()
          current.requestedModel = requestedModel
          current.observedModel = null
        }
      })
    } catch (error) {
      // The start of the attempt could not be recorded, so no session is created and nothing runs.
      await this.failStage(runId, stage, binding, error)
      return false
    }
    this.trace({
      category: 'stage',
      status: 'started',
      summary: `${STAGE_TITLES[stage]} attempt started`,
      bindingId: binding.id,
      runId,
      attemptId,
      agentId: stageRun.agentId,
    })

    try {
      const driver = this.runtimes.forBinding(binding).driver
      const session = await driver.createSession(binding.repositoryPath, `${STAGE_TITLES[stage]} — ${run.id}`)
      this.sessions.set(session.id, {
        runId,
        agentId: stageRun.agentId,
        stage,
        bindingId: binding.id,
        attemptId,
      })
      this.trace({
        category: 'session',
        status: 'started',
        summary: `Session created for ${STAGE_TITLES[stage]}`,
        bindingId: binding.id,
        runId,
        attemptId,
        sessionId: session.id,
        agentId: stageRun.agentId,
      })

      await this.store.update((state) => {
        const current = state.runs
          .find((entry) => entry.id === runId)
          ?.stages.find((entry) => entry.stage === stage)
        if (current) current.sessionId = session.id
      })

      const budgetMs = Math.max(1, binding.budgets.maxRunMinutes) * 60_000

      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        void driver.abort(binding.repositoryPath, session.id)
      }, budgetMs)

      let output = ''
      let observedModel: string | null = null
      const memorySection = this.memory ? memorySectionOf(this.memory.approved(binding.id)) : null
      const context = composeStageContext(
        run,
        stage,
        binding.budgets.maxRepairAttempts,
        binding.budgets.maxContextChars,
        memorySection?.text ?? null,
      )
      if (memorySection) {
        // Which approved entries a run saw is part of its record.
        await this.store.update((state) => {
          const target = state.runs.find((entry) => entry.id === runId)
          if (target) target.memory = { ids: memorySection.ids, hash: memorySection.hash }
        })
      }
      try {
        const reply = await driver.prompt(binding.repositoryPath, session.id, {
          agent: stageRun.agentId,
          text: context.prompt,
          model: requestedModel,
          onToolEvent: (event) =>
            this.trace({
              category: 'tool',
              status: event.status,
              tool: event.tool,
              target: event.target,
              ...(event.callId ? { callId: event.callId } : {}),
              exitCode: event.exitCode,
              ...(event.exitSource || event.enforcement
                ? { payload: { exitSource: event.exitSource, enforcement: event.enforcement } }
                : {}),
              summary: `${event.tool} ${event.status}`,
              bindingId: binding.id,
              runId,
              attemptId,
              sessionId: session.id,
              agentId: stageRun.agentId,
            }),
        })
        output = reply.text
        observedModel = reply.observedModel ?? null
      } finally {
        clearTimeout(timer)
      }

      if (timedOut) throw new Error(`Stage exceeded the ${binding.budgets.maxRunMinutes} minute budget.`)
      if (this.cancelled.has(runId)) return false

      const evidence = await driver.collect(binding.repositoryPath, session.id)
      if (this.memory && stage === 'execute') {
        try {
          this.memory.propose(binding.id, deriveProposals(runId, evidence.commands, this.memory, binding.id))
        } catch (error) {
          console.error('[orchestrator] could not record repo memory proposals:', error)
        }
      }
      const files = evidence.changedFiles.map((file) => ({
        file: toRepoPath(binding.repositoryPath, file.file),
        status: file.status,
        patch: file.patch,
      }))
      const diff = files.map((file) => `${file.file}\n${file.patch}`).join('\n')
      const flags = classifyChanges(files, binding.reviewPolicy ?? DEFAULT_REVIEW_POLICY)

      const { usage, commands, deniedCalls: transcriptDenials } = evidence

      const recorded: Run['stages'][number]['denials'] = []
      await this.tx(false, (state) => {
        const target = state.runs.find((entry) => entry.id === runId)
        const current = target?.stages.find((entry) => entry.stage === stage)
        if (!current) return
        for (const failure of transcriptDenials) {
          // A plugin denial surfaces in the transcript too, with a raw rather than canonical target.
          const fromPlugin = current.denials.some(
            (denial) =>
              denial.tool === failure.tool &&
              failure.detail.includes(
                `Control Tower denied ${denial.tool} on '${denial.target}' (rule ${denial.ruleId})`,
              ),
          )
          const alreadyRecorded =
            fromPlugin ||
            current.denials.some((denial) => denial.tool === failure.tool && denial.target === failure.target)
          if (alreadyRecorded) continue
          const denial = {
            at: new Date().toISOString(),
            tool: failure.tool,
            // The Tower's own refusal names its rule ("(rule X)" from a hook, "X: ..." from a Codex approval);
            // otherwise the runtime's own permission rules refused it.
            ruleId:
              (/\(rule ([A-Z0-9-]+)\)/.exec(failure.detail) ??
                /^([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+): /.exec(failure.detail))?.[1] ??
              `${(binding.runtime ?? 'opencode').toUpperCase()}-PERMISSION`,
            target: failure.target,
            detail: failure.detail,
          }
          current.denials.push(denial)
          recorded.push(denial)
        }
        current.status = 'passed'
        current.requestedModel = requestedModel
        current.observedModel = observedModel
        current.context = context.stats
        current.usage = usage
        current.output = output
        current.diff = diff
        current.commands = commands
        current.flags = [
          ...current.flags.filter(
            (flag) => flag.kind === 'injection_suspected' || flag.kind === 'mcp_write_used',
          ),
          ...flags,
        ]
        current.changedFiles = files.map((file) => file.file)
        current.endedAt = new Date().toISOString()
        if (
          current.requestedModel &&
          current.observedModel &&
          current.requestedModel !== current.observedModel
        ) {
          this.audit(state, {
            kind: 'model-mismatch',
            title: `${STAGE_TITLES[stage]} model differs from request`,
            detail: `Requested ${current.requestedModel}; the runtime reported ${current.observedModel}.`,
            bindingId: binding.id,
            runId,
            stage,
            policyVersion: binding.policyVersion,
            ruleId: null,
            attemptId: attemptId ?? undefined,
          })
        }
        this.audit(
          state,
          {
            kind: current.denials.length > 0 ? 'deny' : 'system',
            title: `${STAGE_TITLES[stage]} completed`,
            detail: `${current.denials.length} policy denial(s) recorded.`,
            bindingId: binding.id,
            runId,
            stage,
            policyVersion: binding.policyVersion,
            ruleId: null,
          },
          {
            category: 'stage',
            status: 'completed',
            attemptId,
            sessionId: session.id,
            agentId: stageRun.agentId,
            payload: {
              denials: current.denials.length,
              commands: current.commands.map((c) => ({ command: c.command, exit: c.exit })),
              changedFiles: current.changedFiles ?? [],
              contextChars: context.stats.chars,
              contextEstimatedTokens: context.stats.estimatedTokens,
              contextClipped: context.stats.sections.filter((section) => section.clipped).map((s) => s.name),
              ...(usage.reportedMessages > 0 ? { usage } : {}),
            },
          },
        )
      })
      // OpenCode's plugin posts each call to the Run Inspector itself; the other drivers report only at the end
      // of the stage, so their denials and command exit codes are recorded here.
      if ((binding.runtime ?? 'opencode') !== 'opencode') {
        const common = {
          bindingId: binding.id,
          runId,
          attemptId,
          sessionId: session.id,
          agentId: stageRun.agentId,
        }
        for (const denial of recorded) {
          this.trace({
            ...common,
            category: 'policy',
            status: 'denied',
            tool: denial.tool,
            target: denial.target,
            ruleId: denial.ruleId,
            summary: `${denial.tool} denied by ${denial.ruleId}`,
          })
        }
        for (const command of commands) {
          this.trace({
            ...common,
            category: 'command',
            status: command.exit === 0 ? 'completed' : 'failed',
            tool: 'bash',
            target: command.command,
            exitCode: command.exit,
            ...(command.exitSource || command.enforcement
              ? { payload: { exitSource: command.exitSource, enforcement: command.enforcement } }
              : {}),
            summary: `${command.command} exited ${command.exit ?? 'with an unknown code'}`,
          })
        }
      }
      return true
    } catch (error) {
      await this.failStage(runId, stage, binding, error)
      return false
    }
  }

  private async failStage(runId: string, stage: Stage, binding: Binding, error: unknown) {
    const detail = error instanceof Error ? error.message : String(error)
    await this.tx(false, (state) => {
      const target = state.runs.find((entry) => entry.id === runId)
      const current = target?.stages.find((entry) => entry.stage === stage)
      if (current) {
        current.status = 'failed'
        current.error = detail
        current.endedAt = new Date().toISOString()
      }
      if (target) {
        target.status = 'failed'
        target.endedAt = new Date().toISOString()
      }
      this.audit(
        state,
        {
          kind: 'error',
          title: `${STAGE_TITLES[stage]} failed`,
          detail,
          bindingId: binding.id,
          runId,
          stage,
          policyVersion: binding.policyVersion,
          ruleId: null,
        },
        {
          category: 'stage',
          status: 'failed',
          attemptId: current?.attemptId ?? null,
          payload: { error: detail },
        },
      )
    })
  }

  /** Environment facts a resume or approval must respect; emergency deny and revocation always win. */
  private environmentOf(state: TowerState, run: Run): ResumeEnvironment & { binding: Binding | null } {
    const binding = publishedOf(state, run.bindingId)
    return {
      binding,
      bindingRevoked: binding?.status === 'revoked' || binding === null,
      emergencyDeny: Boolean(state.settings.emergencyDeny),
      policyChanged: Boolean(run.snapshot && binding && binding.policyVersion !== run.snapshot.policyVersion),
      storageDegraded: this.store.health().degraded,
    }
  }

  private contextOf(reason: string, actor: string, options: ControlOptions): ControlContext {
    return {
      requestId: options.requestId ?? `req_${randomUUID().slice(0, 12)}`,
      actor,
      actorId: options.actorId ?? null,
      actorRole: options.actorRole ?? null,
      reason,
      expectedRevision: options.expectedRevision ?? null,
    }
  }

  /**
   * Applies one operator intervention atomically: idempotency and revision are checked, the change and
   * its audit event are stored together, and only then does anything start running. A refused request
   * changes nothing but leaves an audit event.
   */
  private async control(
    runId: string,
    action: ControlAction,
    ctx: ControlContext,
    apply: (state: TowerState, run: Run) => { request: ControlRequest; after?: () => void; detail?: string },
  ): Promise<ControlOutcome> {
    let after: (() => void) | undefined
    let replay = false
    let request: ControlRequest | undefined
    try {
      await this.tx(true, (state) => {
        const run = state.runs.find((entry) => entry.id === runId)
        if (!run) throw new ControlError('Run not found.', 404, 'not_found')
        const earlier = replayOf(run, action, ctx)
        if (earlier) {
          replay = true
          request = earlier
          return
        }
        checkRevision(run, ctx)
        const applied = apply(state, run)
        request = applied.request
        after = applied.after
        this.audit(
          state,
          {
            kind: action === 'review' ? 'approval' : 'system',
            actor: ctx.actor,
            actorId: ctx.actorId ?? undefined,
            actorRole: ctx.actorRole ?? undefined,
            reason: ctx.reason,
            correlationId: ctx.requestId,
            attemptId: applied.request.attemptId ?? undefined,
            title: `Run ${action} ${applied.request.status === 'acknowledged' ? 'requested' : 'recorded'}`,
            detail: applied.detail ?? applied.request.result,
            bindingId: run.bindingId,
            runId,
            stage: applied.request.stage,
            policyVersion: run.policyVersion,
            ruleId: `CONTROL-${action.toUpperCase()}`,
          },
          {
            category: 'control',
            status: applied.request.status === 'acknowledged' ? 'info' : 'completed',
            attemptId: applied.request.attemptId,
            summary: `${action} ${applied.request.status === 'acknowledged' ? 'requested' : 'recorded'} by ${ctx.actor}`,
            payload: {
              requestId: ctx.requestId,
              reason: ctx.reason,
              from: applied.request.fromStatus,
              to: applied.request.toStatus,
              revision: applied.request.revisionAfter,
            },
          },
        )
      })
    } catch (error) {
      if (error instanceof ControlError && error.code !== 'not_found')
        await this.auditRefusal(runId, action, ctx, error)
      throw error
    }
    after?.()
    return { run: this.currentRun(runId)!, request: request!, replay }
  }

  private async auditRefusal(runId: string, action: ControlAction, ctx: ControlContext, error: ControlError) {
    try {
      await this.store.update((state) => {
        const run = state.runs.find((entry) => entry.id === runId)
        appendAudit(state, {
          kind: 'review',
          actor: ctx.actor,
          actorId: ctx.actorId ?? undefined,
          actorRole: ctx.actorRole ?? undefined,
          reason: ctx.reason,
          correlationId: ctx.requestId,
          title: `Run ${action} refused`,
          detail: error.message,
          bindingId: run?.bindingId ?? null,
          runId,
          stage: null,
          policyVersion: run?.policyVersion ?? null,
          ruleId: 'CONTROL-REFUSED',
        })
      })
    } catch (storage) {
      console.error('[orchestrator] could not record a refused control request:', storage)
    }
  }

  private resumeAdvance(runId: string) {
    void this.advance(runId).catch((error) => {
      console.error(`[orchestrator] run ${runId} aborted after a control action:`, error)
    })
  }

  /** Records a human decision on a stage waiting at a gate. Approval cannot clear a pause or a block. */
  async review(
    runId: string,
    stage: Stage,
    decision: 'approved' | 'rejected',
    note: string,
    actor = 'system',
    options: ControlOptions = {},
  ): Promise<ControlOutcome> {
    const ctx = this.contextOf(note || 'No reviewer note supplied.', actor, options)
    return this.control(runId, 'review', ctx, (state, run) => {
      const current = run.stages.find((entry) => entry.stage === stage)
      if (!current || current.status !== 'awaiting_review') {
        throw new ControlError('That stage is not awaiting review.', 409, 'not_awaiting_review')
      }
      if (options.attemptId && current.attemptId && options.attemptId !== current.attemptId) {
        throw new ControlError(
          'That attempt has been replaced; your decision was about an earlier one. Reload and review the current attempt.',
          409,
          'stale_attempt',
        )
      }
      const environment = this.environmentOf(state, run)
      if (decision === 'approved') {
        if (run.escalation?.reason === 'repair_authorization') {
          throw new ControlError(
            'This stop is waiting for repair authorization. Authorize the repair, or reject to end the run.',
            409,
            'use_repair',
          )
        }
        if (environment.bindingRevoked || environment.emergencyDeny) {
          throw new ControlError(
            environment.emergencyDeny
              ? 'An emergency deny is in force, so the run cannot continue. Reject to end it.'
              : 'The binding was revoked, so the run cannot continue. Reject to end it.',
            409,
            'blocked',
          )
        }
      }
      const from = run.status
      const held = controlOf(run).pause === 'held'
      current.review = { decision, note, at: new Date().toISOString() }
      current.status = decision === 'approved' ? 'passed' : 'rejected'
      run.status = decision === 'approved' ? (held ? 'paused' : 'running') : 'failed'
      run.escalation = null
      if (decision === 'rejected') {
        run.endedAt = new Date().toISOString()
        controlOf(run).pause = 'none'
      }
      const request = record(
        run,
        'review',
        ctx,
        from,
        decision === 'approved'
          ? held
            ? 'Approved. The run stays paused until it is resumed.'
            : 'Approved. The run continues.'
          : 'Rejected. The run is stopped.',
        { stage, attemptId: current.attemptId ?? null },
      )
      return {
        request,
        detail: note || 'No reviewer note supplied.',
        after: decision === 'approved' && !held ? () => this.resumeAdvance(runId) : undefined,
      }
    })
  }

  async pause(
    runId: string,
    reason: string,
    actor = 'system',
    options: ControlOptions = {},
  ): Promise<ControlOutcome> {
    const ctx = this.contextOf(reason, actor, options)
    return this.control(runId, 'pause', ctx, (_state, run) => ({ request: requestPause(run, ctx) }))
  }

  /** Continues from a confirmed boundary, after checking policy, revocation, gates and storage health. */
  async resume(
    runId: string,
    reason: string,
    actor = 'system',
    options: ControlOptions = {},
  ): Promise<ControlOutcome> {
    const ctx = this.contextOf(reason, actor, options)
    return this.control(runId, 'resume', ctx, (state, run) => {
      const environment = this.environmentOf(state, run)
      const interrupted =
        run.status === 'recovery_required' ? this.interruptedStages(run, environment.binding) : []
      const { request, mode } = requestResume(run, ctx, environment)
      if (mode === 'recover') {
        // Replaying work is the operator's explicit decision; the interrupted attempt is kept, not overwritten.
        for (const name of interrupted) {
          archiveAttempt(run, name, 'recovery')
          run.stages = run.stages.map((entry) => (entry.stage === name ? freshStage(entry) : entry))
        }
        request.result = `Resumed after restart. ${interrupted.length > 0 ? `${interrupted.map((name) => STAGE_TITLES[name]).join(', ')} will run again as a new attempt; the interrupted one is kept.` : 'No stage needed to run again.'}`
      }
      return { request, after: mode === 'unhold' ? undefined : () => this.resumeAdvance(runId) }
    })
  }

  /** The stage to replay after a restart, if any: the one that was running, or one passed but not yet reviewed. */
  private interruptedStages(run: Run, binding: Binding | null): Stage[] {
    let last = -1
    run.stages.forEach((entry, index) => {
      if (entry.status !== 'pending') last = index
    })
    const stage = run.stages[last]
    if (!stage) return []
    if (stage.status === 'running' || stage.status === 'failed') return [stage.stage]
    const gate = binding?.pipeline.find((entry) => entry.stage === stage.stage)
    const reviewed = (stage.autoReviews ?? []).some((review) => review.verdict === 'pass')
    if (stage.status === 'passed' && gate?.autoReview !== false && !reviewed && !stage.review)
      return [stage.stage]
    return []
  }

  /** A person authorizes another repair attempt after a failed Execute, within the configured budget. */
  async authorizeRepair(
    runId: string,
    reason: string,
    actor = 'system',
    options: ControlOptions = {},
  ): Promise<ControlOutcome> {
    const ctx = this.contextOf(reason, actor, options)
    return this.control(runId, 'repair', ctx, (state, run) => {
      const binding = publishedOf(state, run.bindingId) ?? undefined
      if (run.status !== 'awaiting_review' || run.escalation?.reason !== 'repair_authorization' || !binding) {
        throw new ControlError(
          'This run is not waiting for repair authorization.',
          409,
          'not_awaiting_repair',
        )
      }
      if (controlOf(run).pause === 'held') {
        throw new ControlError(
          'An operator hold is in force. Resume the run first, then authorize the repair.',
          409,
          'on_hold',
        )
      }
      const environment = this.environmentOf(state, run)
      if (environment.bindingRevoked || environment.emergencyDeny || environment.policyChanged) {
        throw new ControlError('The run can no longer continue under current restrictions.', 409, 'blocked')
      }
      if (run.repairs.length >= binding.budgets.maxRepairAttempts) {
        throw new ControlError(
          `The repair budget (${binding.budgets.maxRepairAttempts}) is spent. Reject to end the run.`,
          409,
          'budget_spent',
        )
      }
      const execute = run.stages.find((entry) => entry.stage === 'execute')
      const failed = (execute?.commands ?? []).filter((command) => command.exit !== 0)
      const from = run.status
      const stage = run.stages.find((entry) => entry.stage === 'execute')
      const attemptId = stage?.attemptId ?? null
      if (execute) execute.status = 'passed'
      run.escalation = null
      run.status = 'running'
      controlOf(run).pause = 'none'
      this.applyRepair(state, run, binding, failed, ctx.actor)
      const request = record(
        run,
        'repair',
        ctx,
        from,
        `Repair attempt ${run.repairs.length} of ${binding.budgets.maxRepairAttempts} authorized. The failing attempt is preserved.`,
        { stage: 'execute', attemptId },
      )
      return { request, after: () => this.resumeAdvance(runId) }
    })
  }

  /**
   * Stop: the intent is stored first, then the runtime is asked to abort, then the outcome is stored.
   * "Stopped" means no further stage will start; it does not undo work or prove a started command ended.
   */
  async stop(
    runId: string,
    reason: string,
    actor = 'system',
    options: ControlOptions = {},
  ): Promise<ControlOutcome> {
    const ctx = this.contextOf(reason, actor, options)
    const outcome = await this.control(runId, 'stop', ctx, (_state, run) => ({
      request: requestStop(run, ctx),
    }))
    if (outcome.replay) return outcome
    this.cancelled.add(runId)
    const runtime = await this.abortSessions(outcome.run)
    const note = runtime.unconfirmedSessions.length
      ? `Stopped. The runtime did not confirm ${runtime.unconfirmedSessions.length} session(s); a command they started may still be running.`
      : 'Stopped. The runtime accepted the abort; processes a command already launched may not have ended.'
    await this.finish(runId, 'cancelled', reason, actor, { note, runtime }, ctx)
    return { ...outcome, run: this.currentRun(runId)! }
  }

  private async abortSessions(run: Run): Promise<NonNullable<ControlRequest['runtime']>> {
    const unconfirmed: string[] = []
    let asked = 0
    for (const stage of run.stages) {
      // Only a stage still running has a live session to abort.
      if (!stage.sessionId || stage.status !== 'running') continue
      asked += 1
      try {
        const driver = this.runtimes.forBinding(this.bindingOf(run) ?? {}).driver
        const accepted = await driver.abort(run.repositoryPath, stage.sessionId)
        if (!accepted) unconfirmed.push(stage.sessionId)
      } catch {
        unconfirmed.push(stage.sessionId)
      }
    }
    return { acknowledged: asked === 0 ? null : unconfirmed.length === 0, unconfirmedSessions: unconfirmed }
  }

  /**
   * Runs found mid-flight at startup cannot be trusted to have finished or to be safe to repeat, so they
   * wait for an operator instead of being silently restarted. A stop that was in progress is completed.
   */
  async recover(): Promise<{ held: string[]; stopped: string[] }> {
    const held: string[] = []
    const stopped: string[] = []
    for (const run of this.store.get().runs) {
      if (run.status === 'cancelling') {
        await this.finish(run.id, 'cancelled', 'Completed after a restart.', 'system', {
          note: 'Stop completed after a Tower restart; the runtime state of its sessions is unknown.',
          runtime: {
            acknowledged: null,
            unconfirmedSessions: run.stages.flatMap((s) =>
              s.sessionId && s.status === 'running' ? [s.sessionId] : [],
            ),
          },
        })
        stopped.push(run.id)
        continue
      }
      if (run.status !== 'running' && run.status !== 'pause_requested') continue
      await this.tx(true, (state) => {
        const target = state.runs.find((entry) => entry.id === run.id)
        if (!target) return
        const binding = publishedOf(state, target.bindingId)
        const interrupted = this.interruptedStages(target, binding)
        const control = controlOf(target)
        const previous = target.status
        target.status = 'recovery_required'
        control.pause = 'held'
        control.revision += 1
        control.recovery = {
          at: new Date().toISOString(),
          previousStatus: previous,
          interruptedStages: interrupted,
        }
        this.audit(
          state,
          {
            kind: 'alert',
            title: 'Run needs recovery after a restart',
            detail: `The Tower restarted while this run was ${previous.replace(/_/g, ' ')}. ${interrupted.length ? `${interrupted.map((name) => STAGE_TITLES[name]).join(', ')} was in flight and its outcome is unknown. ` : ''}Nothing will run again until an owner or admin resumes it.`,
            bindingId: target.bindingId,
            runId: target.id,
            stage: interrupted[0] ?? null,
            policyVersion: target.policyVersion,
            ruleId: 'RUN-RECOVERY-REQUIRED',
          },
          {
            category: 'capture',
            status: 'interrupted',
            summary: 'Tower restarted while the run was in flight; recovery required',
            payload: { interruptedStages: interrupted },
          },
        )
      })
      held.push(run.id)
    }
    return { held, stopped }
  }

  /** Called by the in-repo plugin for every decision it makes, including those of subagents. */
  async recordDecision(
    sessionId: string,
    input: {
      kind: AuditKind | 'fetch' | 'mcp-write' | 'pipeline'
      tool: string
      target: string
      ruleId: string
      detail: string
    },
    ancestors: string[] = [],
    /** The binding the plugin authenticated as; a session owned by another binding is not attributed. */
    bindingId?: string,
  ) {
    const owner =
      [sessionId, ...ancestors]
        .map((id) => this.ownerOf(id, bindingId) ?? undefined)
        .find((entry) => entry !== undefined) ?? null
    await this.store.update((state) => {
      const run = owner ? state.runs.find((entry) => entry.id === owner.runId) : undefined
      const stage = run?.stages.find((entry) => entry.stage === owner?.stage)
      if (stage && input.kind === 'deny') {
        const denial: DenialRecord = {
          at: new Date().toISOString(),
          tool: input.tool,
          ruleId: input.ruleId,
          target: input.target,
          detail: input.detail,
        }
        stage.denials.push(denial)
      }
      if (stage && input.kind === 'fetch' && input.target) {
        stage.fetchedUrls = [...new Set([...(stage.fetchedUrls ?? []), input.target])]
      }
      if (stage && input.kind === 'alert') {
        stage.flags.push({ kind: 'injection_suspected', file: input.target, detail: input.detail })
      }
      if (stage && input.kind === 'mcp-write') {
        stage.flags.push({ kind: 'mcp_write_used', file: input.target, detail: input.detail })
      }
      if (input.kind === 'pipeline') {
        this.audit(state, {
          actor: 'plugin',
          kind: input.ruleId.startsWith('HUMAN-')
            ? 'approval'
            : input.ruleId.startsWith('REVIEW-')
              ? 'review'
              : 'system',
          title: `Manual session: ${input.target} ${input.ruleId.toLowerCase().replace(/-/g, ' ')}`,
          detail: input.detail,
          bindingId: null,
          runId: owner?.runId ?? null,
          stage: null,
          policyVersion: null,
          ruleId: input.ruleId,
        })
      }
      if (
        input.kind === 'deny' ||
        input.kind === 'error' ||
        input.kind === 'alert' ||
        input.kind === 'mcp-write'
      ) {
        this.audit(state, {
          actor: 'plugin',
          kind: input.kind === 'mcp-write' ? 'review' : input.kind,
          title:
            input.kind === 'alert'
              ? `Possible prompt injection via ${input.tool}`
              : input.kind === 'mcp-write'
                ? `MCP write tool used: ${input.tool}`
                : input.kind === 'error'
                  ? `${input.tool} error`
                  : `${input.tool} denied`,
          detail: input.target ? `${input.detail} Target: ${input.target}` : input.detail,
          bindingId: null,
          runId: owner?.runId ?? null,
          stage: owner?.stage ?? null,
          policyVersion: null,
          ruleId: input.ruleId,
        })
      }
    })
  }

  /**
   * Stop on behalf of the system (revocation, emergency deny). It works from every active state and
   * is never subject to revision checks.
   */
  async cancel(runId: string, reason: string, actor = 'system') {
    const run = this.currentRun(runId)
    if (!run || !isActiveRun(run)) return
    if (run.status === 'cancelling') {
      this.cancelled.add(runId)
      await this.finish(runId, 'cancelled', reason, actor)
      return
    }
    try {
      await this.stop(runId, reason, actor)
    } catch (error) {
      if (!(error instanceof StorageError)) throw error
      // Revocation and emergency deny must not depend on storage: stop the work and fix the record in memory.
      console.error(`[orchestrator] could not durably record the stop of ${runId}:`, error)
      this.cancelled.add(runId)
      await this.abortSessions(run)
      await this.store.update((state) => {
        const target = state.runs.find((entry) => entry.id === runId)
        if (!target) return
        target.status = 'cancelled'
        target.endedAt = new Date().toISOString()
        for (const stage of target.stages) {
          if (stage.status === 'pending' || stage.status === 'running') stage.status = 'cancelled'
        }
        this.audit(state, {
          kind: 'revocation',
          actor,
          title: 'Run cancelled',
          detail: `${reason} (recorded in memory only: storage was unavailable)`,
          bindingId: target.bindingId,
          runId,
          stage: null,
          policyVersion: target.policyVersion,
          ruleId: null,
        })
      })
    }
  }

  private async finish(
    runId: string,
    status: Run['status'],
    detail: string,
    actor = 'system',
    stop?: { note: string; runtime: NonNullable<ControlRequest['runtime']> },
    ctx?: ControlContext,
  ) {
    await this.tx(true, (state) => {
      const run = state.runs.find((entry) => entry.id === runId)
      if (!run) return
      run.status = status
      run.endedAt = new Date().toISOString()
      for (const stage of run.stages) {
        if (stage.status === 'pending' || stage.status === 'running') stage.status = 'cancelled'
      }
      const control = controlOf(run)
      control.pause = 'none'
      if (stop) {
        complete(run, 'stop', stop.note, { runtime: stop.runtime })
        control.revision += 1
        detail = `${detail} (${stop.note})`
      }
      this.audit(
        state,
        {
          kind: status === 'passed' ? 'system' : 'revocation',
          actor,
          ...(ctx
            ? {
                actorId: ctx.actorId ?? undefined,
                actorRole: ctx.actorRole ?? undefined,
                reason: ctx.reason,
                correlationId: ctx.requestId,
              }
            : {}),
          title: `Run ${status}`,
          detail,
          bindingId: run.bindingId,
          runId,
          stage: null,
          policyVersion: run.policyVersion,
          ruleId: null,
        },
        {
          category: 'run',
          status: status === 'passed' ? 'completed' : status === 'cancelled' ? 'interrupted' : 'failed',
          payload: { outcome: status, actor },
        },
      )
      const usage = summarizeRunUsage(run)
      if (usage.reported) {
        this.audit(
          state,
          {
            kind: 'usage',
            title: `Run usage: ${usage.totalTokens} tokens`,
            detail:
              `Work ${usage.workTokens}, rework ${usage.reworkTokens}, review ${usage.reviewTokens}` +
              (usage.total.cost > 0 ? `; cost ${usage.total.cost.toFixed(4)}` : '') +
              `. Estimated context sent: ${usage.contextEstimatedTokens} tokens.`,
            bindingId: run.bindingId,
            runId,
            stage: null,
            policyVersion: run.policyVersion,
            ruleId: null,
          },
          {
            category: 'usage',
            status: 'info',
            payload: {
              totalTokens: usage.totalTokens,
              reworkShare: usage.reworkShare,
              cost: usage.total.cost,
            },
          },
        )
      }
    })
  }
}
