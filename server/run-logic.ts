import { access } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  AttemptCause,
  Binding,
  CommandRecord,
  EscalationReason,
  Run,
  RunSnapshot,
  Stage,
  StageAttempt,
  StageRun,
} from '../src/types.js'
import { canonicalJson, sha256 } from './hash.js'

/** Pure pieces of the run pipeline: verdicts, prompts and stage resets, with no I/O beyond file existence. */

export const STAGE_TITLES: Record<Stage, string> = {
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
  bindingId?: string
  attemptId?: string | null
}

/** Session ownership the orchestrator and reviewer share; backed by a persisted table when one is available. */
export class SessionRegistry {
  private readonly cache = new Map<string, SessionOwner>()

  constructor(
    private readonly links: SessionLinksLike | null = null,
    /** Runs after a session is linked, e.g. to attribute events that arrived first. */
    private readonly onLink: ((sessionId: string, owner: SessionOwner) => void) | null = null,
  ) {}

  set(sessionId: string, owner: SessionOwner): void {
    this.links?.link({
      sessionId,
      bindingId: owner.bindingId ?? 'unknown',
      runId: owner.runId,
      attemptId: owner.attemptId ?? null,
      stage: owner.stage,
      agentId: owner.agentId,
      parentSessionId: null,
      source: 'tower',
    })
    this.cache.set(sessionId, owner)
    this.onLink?.(sessionId, owner)
  }

  get(sessionId: string): SessionOwner | undefined {
    const cached = this.cache.get(sessionId)
    if (cached) return cached
    const link = this.links?.get(sessionId)
    if (!link?.runId || !link.stage || !link.agentId) return undefined
    const owner: SessionOwner = {
      runId: link.runId,
      agentId: link.agentId,
      stage: link.stage,
      bindingId: link.bindingId,
      attemptId: link.attemptId,
    }
    this.cache.set(sessionId, owner)
    return owner
  }
}

interface SessionLinksLike {
  link(link: {
    sessionId: string
    bindingId: string
    runId: string | null
    attemptId: string | null
    stage: Stage | null
    agentId: string | null
    parentSessionId: string | null
    source: 'tower' | 'plugin'
  }): unknown
  get(sessionId: string): {
    bindingId: string
    runId: string | null
    attemptId: string | null
    stage: Stage | null
    agentId: string | null
  } | null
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
  const summary = failed
    .map((command) => `"${command.command}" (exit ${command.exit ?? 'unknown'})`)
    .join(', ')
  return {
    kind: 'escalate',
    reason: 'repair_budget_exhausted',
    detail: canRepair
      ? `Still failing after ${repairsUsed} of ${maxRepairs} repair attempt(s): ${summary}.`
      : `Failing with no Implement stage enabled to repair it: ${summary}.`,
  }
}

/** Captures the governing configuration of a binding as it stands now. Contains no secrets. */
export function buildRunSnapshot(binding: Binding, now = new Date()): RunSnapshot {
  const deployment = binding.lastDeployment
  const body = {
    schema: 1 as const,
    bindingId: binding.id,
    policyVersion: binding.policyVersion,
    compilerVersion: deployment?.compilerVersion ?? null,
    deployedAt: deployment?.deployedAt ?? null,
    instructions: structuredClone(deployment?.instructions ?? []),
    skills: structuredClone(deployment?.skills ?? []),
    verificationOk: deployment?.verification.ok ?? null,
    orgPolicyHash: deployment?.orgPolicyHash ?? '',
    configHash: deployment?.configHash ?? null,
    defaultModel: binding.defaultModel,
    agents: binding.agents.map((agent) => ({ id: agent.id, model: agent.model ?? null })),
    pipeline: structuredClone(binding.pipeline),
    budgets: structuredClone(binding.budgets),
  }
  return { ...body, capturedAt: now.toISOString(), hash: sha256(canonicalJson(body)) }
}

/**
 * Preserves the current attempt of a stage before it is reset, so a repair or review revision
 * never destroys the output, commands, reviews or diff of the attempt it replaces.
 */
export function archiveAttempt(run: Run, stage: Stage, supersededBy: Exclude<AttemptCause, 'initial'>): void {
  const current = run.stages.find((entry) => entry.stage === stage)
  if (!current) return
  const attempts = (run.attempts ??= [])
  const previous = attempts.filter((entry) => entry.stage.stage === stage).at(-1) ?? null
  const attempt: StageAttempt = {
    id: current.attemptId ?? `att_${randomUUID().slice(0, 10)}`,
    stage: structuredClone(current),
    ordinal: (previous?.ordinal ?? 0) + 1,
    cause: previous?.supersededBy ?? 'initial',
    previousAttemptId: previous?.id ?? null,
    supersededBy,
    archivedAt: new Date().toISOString(),
  }
  attempts.push(attempt)
}

export const freshStage = (stage: StageRun): StageRun => ({
  ...stage,
  status: 'pending',
  sessionId: null,
  attemptId: null,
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

export async function missingInRepo(repositoryPath: string, paths: string[]): Promise<string[]> {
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

/** Builds the stage prompt from the task plus every prior stage's output. */
export function composeStagePrompt(run: Run, stage: Stage, maxRepairs: number): string {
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
      sections.push(
        `# Open findings from ${STAGE_TITLES[previous.stage]} (account for these)\n\n${open || unresolved.feedback}`,
      )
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
