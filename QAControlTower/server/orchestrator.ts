import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import type {
  AuditEvent,
  AuditKind,
  AutoReview,
  Binding,
  CommandRecord,
  DenialRecord,
  EscalationReason,
  Run,
  Stage,
  StageRun,
  TowerState,
} from '../src/types.js'
import {
  buildReviewPrompt,
  citedPaths,
  decideVerdict,
  nextReviewAction,
  parseVerdict,
  stageChecks,
} from './auto-review.js'
import { REVIEWER_ID } from './catalog.js'
import type { Store } from './store.js'
import { InstancePool, commandsRun, failedToolCalls, textOf } from './opencode-server.js'
import { DEFAULT_REVIEW_POLICY, classifyChanges, toRepoPath } from './review-policy.js'

const STAGE_TITLES: Record<Stage, string> = {
  research: 'Research',
  plan: 'Plan',
  implement: 'Implement',
  execute: 'Execute',
  verify: 'Verify',
}

export interface SessionOwner {
  runId: string
  agentId: string
  stage: Stage
}

export type ExecutionVerdict =
  | { kind: 'pass' }
  | { kind: 'repair'; failed: CommandRecord[] }
  | { kind: 'escalate'; reason: EscalationReason; detail: string }

/** Decides what follows an Execute stage from exit codes alone, never from agent prose. */
export function assessExecution(
  commands: CommandRecord[],
  repairsUsed: number,
  maxRepairs: number,
  canRepair: boolean,
): ExecutionVerdict {
  if (commands.length === 0) {
    return {
      kind: 'escalate',
      reason: 'no_test_evidence',
      detail: 'The Execute stage ran no commands, so there is no test evidence to judge.',
    }
  }
  const failed = commands.filter((command) => command.exit !== 0)
  if (failed.length === 0) return { kind: 'pass' }
  if (canRepair && repairsUsed < maxRepairs) return { kind: 'repair', failed }
  const summary = failed.map((command) => `"${command.command}" (exit ${command.exit ?? 'unknown'})`).join(', ')
  return {
    kind: 'escalate',
    reason: 'repair_budget_exhausted',
    detail: canRepair
      ? `Still failing after ${repairsUsed} of ${maxRepairs} repair attempt(s): ${summary}.`
      : `Failing with no Implement stage enabled to repair it: ${summary}.`,
  }
}

const freshStage = (stage: StageRun): StageRun => ({
  ...stage,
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
  fetchedUrls: [],
  review: null,
  error: null,
})

/** Plan output plus the lines it wrote, which is what later stages are held to. */
export function planTextOf(run: Run): string {
  const plan = run.stages.find((stage) => stage.stage === 'plan')
  if (!plan) return ''
  const written = plan.diff
    .split(/\r?\n/)
    .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    .map((line) => line.slice(1))
    .join('\n')
  return [plan.output, written].filter(Boolean).join('\n\n')
}

async function missingInRepo(repositoryPath: string, paths: string[]): Promise<string[]> {
  const missing: string[] = []
  for (const path of paths) {
    const absolute = resolve(repositoryPath, path)
    const rel = relative(repositoryPath, absolute)
    if (rel.startsWith('..') || isAbsolute(rel)) continue
    const found = await access(absolute).then(
      () => true,
      () => false,
    )
    if (!found) missing.push(path)
  }
  return missing
}

export class Orchestrator {
  /** Lets the in-repo plugin resolve which governed agent owns a live session. */
  private readonly sessions = new Map<string, SessionOwner>()
  private readonly cancelled = new Set<string>()

  constructor(
    private readonly store: Store<TowerState>,
    private readonly pool: InstancePool,
  ) {}

  ownerOf(sessionId: string): SessionOwner | null {
    return this.sessions.get(sessionId) ?? null
  }

  private audit(
    state: TowerState,
    input: Omit<AuditEvent, 'id' | 'at'> & { kind: AuditKind },
  ): void {
    state.audit.unshift({ ...input, id: `evt_${randomUUID().slice(0, 8)}`, at: new Date().toISOString() })
    if (state.audit.length > 1000) state.audit.length = 1000
  }

  async startRun(binding: Binding, task: string): Promise<Run> {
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
      repairs: [],
      escalation: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
    }

    await this.store.update((state) => {
      state.runs.unshift(run)
      this.audit(state, {
        kind: 'system',
        title: 'Run accepted',
        detail: task,
        bindingId: binding.id,
        runId: run.id,
        stage: null,
        policyVersion: binding.policyVersion,
        ruleId: null,
      })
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
      const injected = (this.currentRun(runId)?.stages.find((entry) => entry.stage === next.stage)?.flags ?? []).filter(
        (flag) => flag.kind === 'injection_suspected',
      )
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
        const reviewed = await this.autoReviewStage(runId, next.stage, binding)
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
        await this.store.update((state) => {
          const target = state.runs.find((entry) => entry.id === runId)
          if (!target) return
          const stage = target.stages.find((entry) => entry.stage === next.stage)
          if (stage) stage.status = 'awaiting_review'
          target.status = 'awaiting_review'
          this.audit(state, {
            kind: 'review',
            title: `${STAGE_TITLES[next.stage]} awaiting human review`,
            detail: 'The pipeline is paused until a reviewer approves or rejects this stage.',
            bindingId: binding.id,
            runId,
            stage: next.stage,
            policyVersion: binding.policyVersion,
            ruleId: null,
          })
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
    await this.store.update((state) => {
      const target = state.runs.find((entry) => entry.id === runId)
      if (!target) return
      const current = target.stages.find((entry) => entry.stage === stage)
      if (current) current.status = 'awaiting_review'
      target.status = 'awaiting_review'
      target.escalation = { reason, stage, detail, at: new Date().toISOString() }
      this.audit(state, {
        kind: 'review',
        title: `Escalated for human review: ${reason.replace(/_/g, ' ')}`,
        detail,
        bindingId: binding.id,
        runId,
        stage,
        policyVersion: binding.policyVersion,
        ruleId: null,
      })
    })
  }

  /**
   * Independent review of one stage on the Reviewer's own model. Automated checks run first
   * and a failed blocking check forces rework regardless of the model's verdict.
   */
  private async autoReviewStage(
    runId: string,
    stage: Stage,
    binding: Binding,
  ): Promise<'pass' | 'rework' | 'escalated' | 'aborted'> {
    const run = this.currentRun(runId)
    const stageRun = run?.stages.find((entry) => entry.stage === stage)
    const reviewer = binding.agents.find((agent) => agent.id === REVIEWER_ID)
    if (!run || !stageRun) return 'aborted'
    if (!reviewer?.model) {
      await this.escalate(runId, binding, stage, 'review_failed', 'No reviewer model is configured.')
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
      const instance = await this.pool.get(binding.repositoryPath)
      const session = await instance.createSession(`Review ${STAGE_TITLES[stage]} #${round} — ${run.id}`)
      sessionId = session.id
      this.sessions.set(session.id, { runId, agentId: REVIEWER_ID, stage })
      const timer = setTimeout(() => void instance.abort(session.id), Math.max(1, binding.budgets.maxRunMinutes) * 60_000)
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
      await this.escalate(runId, binding, stage, 'review_failed', `Reviewer could not run: ${detail}`)
      return 'escalated'
    }
    if (this.cancelled.has(runId)) return 'aborted'
    if (!parsed) {
      await this.escalate(runId, binding, stage, 'review_failed', 'The reviewer did not return a valid verdict.')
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
    const reworks = [...(stageRun.autoReviews ?? []), record].filter((entry) => entry.verdict !== 'pass').length
    const humanGate = binding.pipeline.find((gate) => gate.stage === stage)?.review === 'blocking'
    const action = nextReviewAction(decided.verdict, reworks, maxRounds, humanGate)

    await this.store.update((state) => {
      const target = state.runs.find((entry) => entry.id === runId)
      if (!target) return
      target.stages = target.stages.map((entry) => {
        if (entry.stage !== stage) return entry
        const reviews = [...(entry.autoReviews ?? []), record]
        return action === 'rework' ? { ...freshStage(entry), autoReviews: reviews } : { ...entry, autoReviews: reviews }
      })
      this.audit(state, {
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
      })
    })

    if (action === 'pass' || action === 'continue') return 'pass'
    if (action === 'rework') return 'rework'
    await this.escalate(
      runId,
      binding,
      stage,
      'review_rounds_exhausted',
      `Still not passing after ${maxRounds} rework round(s): ${decided.feedback}`,
    )
    return 'escalated'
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

    await this.store.update((state) => {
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
      target.stages = target.stages.map((entry) =>
        entry.stage === 'implement' || entry.stage === 'execute' ? freshStage(entry) : entry,
      )
      this.audit(state, {
        kind: 'system',
        title: `Repair attempt ${target.repairs.length} of ${binding.budgets.maxRepairAttempts}`,
        detail: `Failing: ${verdict.failed.map((command) => command.command).join(', ')}`,
        bindingId: binding.id,
        runId,
        stage: 'implement',
        policyVersion: binding.policyVersion,
        ruleId: null,
      })
    })
    return 'repair'
  }

  /** Builds the stage prompt from the task plus every prior stage's output. */
  private composePrompt(run: Run, stage: Stage, maxRepairs: number): string {
    const sections = [`# Task\n\n${run.task}`]
    for (const previous of run.stages) {
      if (previous.stage === stage) break
      if (!previous.output) continue
      const approved = previous.review?.decision === 'approved' ? ' (approved by reviewer)' : ''
      sections.push(`# ${STAGE_TITLES[previous.stage]} output${approved}\n\n${previous.output}`)
      if (previous.review?.note) {
        sections.push(`# Reviewer note on ${STAGE_TITLES[previous.stage]}\n\n${previous.review.note}`)
      }
      const unresolved = previous.autoReviews?.at(-1)
      if (unresolved && unresolved.verdict !== 'pass') {
        const open = unresolved.findings
          .filter((finding) => finding.severity !== 'minor')
          .map((finding) => `- [${finding.severity}] ${finding.problem} (${finding.evidence})`)
          .join('\n')
        sections.push(`# Open findings from ${STAGE_TITLES[previous.stage]} (account for these)\n\n${open || unresolved.feedback}`)
      }
    }
    const repair = run.repairs.at(-1)
    if (stage === 'implement' && repair) {
      const failures = repair.failedCommands
        .map((command) => `$ ${command.command}\n(exit ${command.exit ?? 'unknown'})\n${command.output}`)
        .join('\n\n')
      sections.push(
        `# Repair attempt ${repair.attempt} of ${maxRepairs}\n\nThe previous implementation failed verification. Fix the cause of these failures without weakening the tests.\n\n${failures}`,
      )
    }
    const lastReview = run.stages.find((entry) => entry.stage === stage)?.autoReviews?.at(-1)
    if (lastReview?.verdict === 'revise') {
      const findings = lastReview.findings
        .map((finding) => `- [${finding.severity}] ${finding.claim}: ${finding.problem} (${finding.evidence})`)
        .join('\n')
      sections.push(
        `# Independent review feedback (round ${lastReview.round})\n\nYour previous attempt at this stage was sent back. Address every point.\n\n${lastReview.feedback}\n\n${findings}`,
      )
    }
    sections.push(`# Your stage\n\nYou are the ${STAGE_TITLES[stage]} stage. Complete only this stage.`)
    return sections.join('\n\n---\n\n')
  }

  private async runStage(runId: string, stage: Stage, binding: Binding): Promise<boolean> {
    const run = this.currentRun(runId)
    if (!run) return false
    const stageRun = run.stages.find((entry) => entry.stage === stage)
    if (!stageRun) return false

    await this.store.update((state) => {
      const target = state.runs.find((entry) => entry.id === runId)
      const current = target?.stages.find((entry) => entry.stage === stage)
      if (current) {
        current.status = 'running'
        current.startedAt = new Date().toISOString()
      }
    })

    try {
      const instance = await this.pool.get(binding.repositoryPath)
      const session = await instance.createSession(`${STAGE_TITLES[stage]} — ${run.id}`)
      this.sessions.set(session.id, { runId, agentId: stageRun.agentId, stage })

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
          this.composePrompt(run, stage, binding.budgets.maxRepairAttempts),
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

      await this.store.update((state) => {
        const target = state.runs.find((entry) => entry.id === runId)
        const current = target?.stages.find((entry) => entry.stage === stage)
        if (!current) return
        for (const failure of transcriptDenials) {
          // A plugin denial surfaces in the transcript too, with a raw rather than canonical target.
          const fromPlugin = current.denials.some(
            (denial) =>
              denial.tool === failure.tool &&
              failure.detail.includes(`Control Tower denied ${denial.tool} on '${denial.target}' (rule ${denial.ruleId})`),
          )
          const alreadyRecorded =
            fromPlugin ||
            current.denials.some(
              (denial) => denial.tool === failure.tool && denial.target === failure.target,
            )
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
          ...current.flags.filter((flag) => flag.kind === 'injection_suspected' || flag.kind === 'mcp_write_used'),
          ...flags,
        ]
        current.changedFiles = files.map((file) => file.file)
        current.endedAt = new Date().toISOString()
        this.audit(state, {
          kind: current.denials.length > 0 ? 'deny' : 'system',
          title: `${STAGE_TITLES[stage]} completed`,
          detail: `${current.denials.length} policy denial(s) recorded.`,
          bindingId: binding.id,
          runId,
          stage,
          policyVersion: binding.policyVersion,
          ruleId: null,
        })
      })
      return true
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      await this.store.update((state) => {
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
        this.audit(state, {
          kind: 'error',
          title: `${STAGE_TITLES[stage]} failed`,
          detail,
          bindingId: binding.id,
          runId,
          stage,
          policyVersion: binding.policyVersion,
          ruleId: null,
        })
      })
      return false
    }
  }

  async review(runId: string, stage: Stage, decision: 'approved' | 'rejected', note: string) {
    await this.store.update((state) => {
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
      this.audit(state, {
        kind: 'approval',
        title: `${STAGE_TITLES[stage]} ${decision}`,
        detail: note || 'No reviewer note supplied.',
        bindingId: run.bindingId,
        runId,
        stage,
        policyVersion: run.policyVersion,
        ruleId: null,
      })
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
    input: { kind: AuditKind | 'fetch' | 'mcp-write' | 'pipeline'; tool: string; target: string; ruleId: string; detail: string },
    ancestors: string[] = [],
  ) {
    const owner =
      [sessionId, ...ancestors].map((id) => this.sessions.get(id)).find((entry) => entry !== undefined) ?? null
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
          kind: input.ruleId.startsWith('HUMAN-') ? 'approval' : input.ruleId.startsWith('REVIEW-') ? 'review' : 'system',
          title: `Manual session: ${input.target} ${input.ruleId.toLowerCase().replace(/-/g, ' ')}`,
          detail: input.detail,
          bindingId: null,
          runId: owner?.runId ?? null,
          stage: null,
          policyVersion: null,
          ruleId: input.ruleId,
        })
      }
      if (input.kind === 'deny' || input.kind === 'error' || input.kind === 'alert' || input.kind === 'mcp-write') {
        this.audit(state, {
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

  async cancel(runId: string, reason: string) {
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
    await this.finish(runId, 'cancelled', reason)
  }

  private async finish(runId: string, status: Run['status'], detail: string) {
    await this.store.update((state) => {
      const run = state.runs.find((entry) => entry.id === runId)
      if (!run) return
      run.status = status
      run.endedAt = new Date().toISOString()
      for (const stage of run.stages) {
        if (stage.status === 'pending' || stage.status === 'running') stage.status = 'cancelled'
      }
      this.audit(state, {
        kind: status === 'passed' ? 'system' : 'revocation',
        title: `Run ${status}`,
        detail,
        bindingId: run.bindingId,
        runId,
        stage: null,
        policyVersion: run.policyVersion,
        ruleId: null,
      })
    })
  }
}
