import { randomUUID } from 'node:crypto'
import type {
  AuditKind,
  Binding,
  DenialRecord,
  EscalationReason,
  Run,
  Stage,
  StageRun,
  TowerState,
} from '../src/types.js'
import { appendAudit, type AuditInput } from './audit.js'
import { StageReviewer } from './stage-review.js'
import {
  archiveAttempt,
  assessExecution,
  buildRunSnapshot,
  composeStagePrompt,
  freshStage,
  planTextOf,
  STAGE_TITLES,
  SessionRegistry,
  type SessionOwner,
} from './run-logic.js'
import type { SessionLinks } from './session-links.js'
import type { TowerTraceInput, TraceRepository } from './trace-repo.js'
import type { StateStore } from './store.js'
import { InstancePool, commandsRun, failedToolCalls, textOf } from './opencode-server.js'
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

export { assessExecution, planTextOf }
export type { SessionOwner }

export class Orchestrator {
  /** Lets the in-repo plugin resolve which governed agent owns a live session. */
  private readonly sessions: SessionRegistry
  private readonly inspector: { links: SessionLinks; trace: TraceRepository } | null
  private readonly cancelled = new Set<string>()

  private readonly stageReviewer: StageReviewer

  constructor(
    private readonly store: StateStore<TowerState>,
    private readonly pool: InstancePool,
    inspector: { links: SessionLinks; trace: TraceRepository } | null = null,
  ) {
    this.inspector = inspector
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
      pool,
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

  async startRun(binding: Binding, task: string, actor = 'system'): Promise<Run> {
    const stages: StageRun[] = binding.pipeline
      .filter((gate) => gate.enabled)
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

    const run: Run = {
      id: `run_${randomUUID().slice(0, 10)}`,
      bindingId: binding.id,
      repositoryPath: binding.repositoryPath,
      repositoryName: binding.repositoryName,
      policyVersion: binding.policyVersion,
      task,
      status: 'running',
      stages,
      snapshot: buildRunSnapshot(binding),
      attempts: [],
      repairs: [],
      escalation: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
    }

    // The run is only accepted once it is durably recorded; otherwise nothing is dispatched.
    await this.tx(true, (state) => {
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
    return this.store.get().bindings.find((binding) => binding.id === run.bindingId) ?? null
  }

  /** Runs stages until the pipeline completes, fails, or reaches a blocking gate. */
  async advance(runId: string): Promise<void> {
    for (;;) {
      const run = this.currentRun(runId)
      if (!run || run.status !== 'running') return
      const binding = this.bindingOf(run)
      if (!binding) return

      if (binding.status === 'revoked') {
        await this.finish(runId, 'cancelled', 'Binding was revoked.')
        return
      }

      const next = run.stages.find((stage) => stage.status === 'pending')
      if (!next) {
        await this.finish(runId, 'passed', 'All stages completed.')
        return
      }

      const gate = binding.pipeline.find((entry) => entry.stage === next.stage)
      const ok = await this.runStage(runId, next.stage, binding)
      if (!ok) return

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
        if (reviewed === 'rework') continue
        if (reviewed !== 'pass') return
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
          target.status = 'awaiting_review'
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
      target.status = 'awaiting_review'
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
    )
    if (verdict.kind === 'pass') return 'pass'
    if (verdict.kind === 'escalate') {
      await this.escalate(runId, binding, 'execute', verdict.reason, verdict.detail)
      return 'escalated'
    }

    await this.tx(false, (state) => {
      const target = state.runs.find((entry) => entry.id === runId)
      if (!target) return
      const implement = target.stages.find((entry) => entry.stage === 'implement')
      target.repairs.push({
        attempt: target.repairs.length + 1,
        at: new Date().toISOString(),
        failedCommands: verdict.failed,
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
          detail: `Failing: ${verdict.failed.map((command) => command.command).join(', ')}`,
          bindingId: binding.id,
          runId,
          stage: 'implement',
          policyVersion: binding.policyVersion,
          ruleId: null,
        },
        {
          category: 'stage',
          status: 'info',
          payload: {
            cause: 'repair',
            failed: verdict.failed.map((c) => ({ command: c.command, exit: c.exit })),
          },
        },
      )
    })
    return 'repair'
  }

  private async runStage(runId: string, stage: Stage, binding: Binding): Promise<boolean> {
    const run = this.currentRun(runId)
    if (!run) return false
    const stageRun = run.stages.find((entry) => entry.stage === stage)
    if (!stageRun) return false

    const attemptId = `att_${randomUUID().slice(0, 10)}`
    try {
      await this.store.commit((state) => {
        const target = state.runs.find((entry) => entry.id === runId)
        const current = target?.stages.find((entry) => entry.stage === stage)
        if (current) {
          current.status = 'running'
          current.attemptId = attemptId
          current.startedAt = new Date().toISOString()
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
      const instance = await this.pool.get(binding.repositoryPath)
      const session = await instance.createSession(`${STAGE_TITLES[stage]} — ${run.id}`)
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

      const agent = binding.agents.find((entry) => entry.id === stageRun.agentId)
      const budgetMs = Math.max(1, binding.budgets.maxRunMinutes) * 60_000

      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        void instance.abort(session.id)
      }, budgetMs)

      let output = ''
      try {
        const message = await instance.prompt(
          session.id,
          stageRun.agentId,
          composeStagePrompt(run, stage, binding.budgets.maxRepairAttempts),
          agent?.model ?? binding.defaultModel,
        )
        output = textOf(message)
      } finally {
        clearTimeout(timer)
      }

      if (timedOut) throw new Error(`Stage exceeded the ${binding.budgets.maxRunMinutes} minute budget.`)
      if (this.cancelled.has(runId)) return false

      const changed = await instance.diff(session.id).catch(() => [])
      const files = changed.map((file) => ({
        file: toRepoPath(binding.repositoryPath, file.file ?? file.path ?? ''),
        status: file.status,
        patch: file.patch ?? file.diff ?? '',
      }))
      const diff = files.map((file) => `${file.file}\n${file.patch}`).join('\n')
      const flags = classifyChanges(files, binding.reviewPolicy ?? DEFAULT_REVIEW_POLICY)

      const transcript = await instance.messages(session.id).catch(() => [])
      const transcriptDenials = failedToolCalls(transcript)
      const commands = commandsRun(transcript)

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
          current.denials.push({
            at: new Date().toISOString(),
            tool: failure.tool,
            ruleId: 'OPENCODE-PERMISSION',
            target: failure.target,
            detail: failure.detail,
          })
        }
        current.status = 'passed'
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
            },
          },
        )
      })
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

  async review(
    runId: string,
    stage: Stage,
    decision: 'approved' | 'rejected',
    note: string,
    actor = 'system',
  ) {
    await this.tx(true, (state) => {
      const run = state.runs.find((entry) => entry.id === runId)
      if (!run) throw new Error('Run not found.')
      const current = run.stages.find((entry) => entry.stage === stage)
      if (!current || current.status !== 'awaiting_review') {
        throw new Error('That stage is not awaiting review.')
      }
      current.review = { decision, note, at: new Date().toISOString() }
      current.status = decision === 'approved' ? 'passed' : 'rejected'
      run.status = decision === 'approved' ? 'running' : 'failed'
      run.escalation = null
      if (decision === 'rejected') run.endedAt = new Date().toISOString()
      this.audit(
        state,
        {
          kind: 'approval',
          actor,
          title: `${STAGE_TITLES[stage]} ${decision}`,
          detail: note || 'No reviewer note supplied.',
          bindingId: run.bindingId,
          runId,
          stage,
          policyVersion: run.policyVersion,
          ruleId: null,
        },
        {
          category: 'review',
          status: decision === 'approved' ? 'allowed' : 'denied',
          attemptId: current.attemptId ?? null,
          payload: { decision, actor },
        },
      )
    })
    if (decision === 'approved') {
      void this.advance(runId).catch((error) => {
        console.error(`[orchestrator] run ${runId} aborted after review:`, error)
      })
    }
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

  async cancel(runId: string, reason: string, actor = 'system') {
    this.cancelled.add(runId)
    const run = this.currentRun(runId)
    if (!run) return
    for (const stage of run.stages) {
      if (!stage.sessionId) continue
      try {
        const instance = await this.pool.get(run.repositoryPath)
        await instance.abort(stage.sessionId)
      } catch {
        // session may already be finished
      }
    }
    await this.finish(runId, 'cancelled', reason, actor)
  }

  private async finish(runId: string, status: Run['status'], detail: string, actor = 'system') {
    await this.tx(true, (state) => {
      const run = state.runs.find((entry) => entry.id === runId)
      if (!run) return
      run.status = status
      run.endedAt = new Date().toISOString()
      for (const stage of run.stages) {
        if (stage.status === 'pending' || stage.status === 'running') stage.status = 'cancelled'
      }
      this.audit(
        state,
        {
          kind: status === 'passed' ? 'system' : 'revocation',
          actor,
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
    })
  }
}
