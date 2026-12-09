import { createHash } from 'node:crypto'
import type {
  FailureCategory,
  FailureRecord,
  IngestionReceipt,
  Run,
  StageRun,
  TestResult,
  TraceCoverage,
} from '../src/types.js'
import { fingerprintOf, FINGERPRINT_VERSION, isFailing, stripAnsi } from './ingestion/index.js'
import type { StoredFailure } from './evidence-repo.js'

export interface FailureInputs {
  run: Run
  stored: StoredFailure[]
  results: TestResult[]
  receipts: IngestionReceipt[]
  coverage: TraceCoverage | null
}

interface AttemptRef {
  id: string
  rank: number
  stage: StageRun
  current: boolean
}

const derivedId = (runId: string, ...parts: (string | number | null)[]) =>
  `fd_${createHash('sha256')
    .update([runId, ...parts].join('\u0000'))
    .digest('hex')
    .slice(0, 12)}`

const firstLine = (value: string | null) =>
  stripAnsi(value ?? '')
    .split('\n')[0]
    .trim()
    .slice(0, 240)

/** Every attempt of the run in the order it happened: superseded ones first, then the ones still current. */
function attemptsOf(run: Run): AttemptRef[] {
  const archived = (run.attempts ?? []).map((attempt, index) => ({
    id: attempt.id,
    rank: index,
    stage: attempt.stage,
    current: false,
  }))
  const current = run.stages
    .filter((stage) => stage.attemptId)
    .map((stage, index) => ({
      id: stage.attemptId as string,
      rank: archived.length + index,
      stage,
      current: true,
    }))
  return [...archived, ...current]
}

/** Required reviews for an attempt: the independent review and, where the gate blocks, a human approval. */
function reviewsSatisfied(run: Run, attempt: AttemptRef): boolean {
  if (!attempt.current) return false
  const stage = attempt.stage
  if (stage.status === 'failed' || stage.status === 'rejected' || stage.status === 'awaiting_review')
    return false
  const gate = run.snapshot?.pipeline.find((entry) => entry.stage === stage.stage)
  const last = (stage.autoReviews ?? []).at(-1)
  const autoOk = gate
    ? gate.autoReview === false || last?.verdict === 'pass'
    : !last || last.verdict === 'pass'
  const humanOk = gate
    ? gate.review !== 'blocking' || stage.review?.decision === 'approved'
    : !stage.review || stage.review.decision === 'approved'
  return autoOk && humanOk
}

export function severityFor(category: FailureCategory): FailureRecord['severity'] {
  if (category === 'test_assertion' || category === 'agent_execution') return 'high'
  if (category === 'policy_denial') return 'low'
  return 'medium'
}

/**
 * Failures for one run, grounded in what was recorded. Observations say what the evidence shows;
 * inferences are kept apart and are rare. A command that exited non-zero stays an execution failure
 * until a test report for the same attempt explains it.
 */
export function buildFailures({ run, stored, results, receipts, coverage }: FailureInputs): FailureRecord[] {
  const attempts = attemptsOf(run)
  const byAttempt = new Map(attempts.map((attempt) => [attempt.id, attempt]))
  const out: FailureRecord[] = []

  // Final outcome of each test per import: the highest retry decides whether it ultimately passed.
  const finals = new Map<string, TestResult>()
  for (const result of results) {
    const key = `${result.executionId}:${result.identity}`
    const seen = finals.get(key)
    if (!seen || result.retry > seen.retry) finals.set(key, result)
  }

  const resultById = new Map(results.map((result) => [result.id, result]))
  for (const failure of stored) {
    const source = failure.resultId ? resultById.get(failure.resultId) : undefined
    let resolution: FailureRecord['resolution'] = 'open'
    let resolvedBy: FailureRecord['resolvedBy'] = null
    const home = failure.attemptId ? byAttempt.get(failure.attemptId) : undefined
    if (source && home) {
      for (const candidate of finals.values()) {
        if (candidate.identity !== source.identity || candidate.status !== 'passed' || !candidate.attemptId)
          continue
        const later = byAttempt.get(candidate.attemptId)
        if (!later || later.rank <= home.rank) continue
        resolvedBy = { attemptId: later.id, resultId: candidate.id }
        resolution = reviewsSatisfied(run, later) ? 'resolved' : 'verified_pending_review'
        if (resolution === 'resolved') break
      }
    }
    out.push({ ...failure, resolution, resolvedBy, refinedBy: null })
  }

  const explainedBy = (attemptId: string | null) =>
    stored.find((entry) => entry.attemptId === attemptId && entry.attemptId !== null)?.id ?? null

  const addStageFailures = (stage: StageRun, attemptId: string | null) => {
    const at = stage.endedAt ?? stage.startedAt ?? run.startedAt
    stage.commands.forEach((command, index) => {
      if (command.exit === 0) return
      const unknownExit = command.exit === null
      const refined = unknownExit ? null : explainedBy(attemptId)
      out.push({
        id: derivedId(run.id, 'command', attemptId, stage.stage, index, command.command),
        runId: run.id,
        attemptId,
        category: 'agent_execution',
        severity: unknownExit ? 'low' : 'high',
        fingerprint: fingerprintOf(run.bindingId, 'agent_execution', {
          suite: stage.stage,
          name: command.command,
          message: `exit ${command.exit}`,
        }),
        fingerprintVersion: FINGERPRINT_VERSION,
        title: unknownExit
          ? `"${command.command}" reported no exit code`
          : `"${command.command}" exited with code ${command.exit}`,
        observation: unknownExit
          ? 'The runtime did not report an exit code, so whether this command succeeded is unknown.'
          : refined
            ? 'The command exited non-zero. A test report imported for this attempt explains what failed (see the linked test failure).'
            : 'The command exited non-zero. That is an execution failure; no test report has been imported that classifies it as an assertion failure.',
        inference: null,
        source: 'command',
        executionId: null,
        resultId: null,
        eventId: null,
        resolution: 'open',
        resolvedBy: null,
        refinedBy: refined,
        at,
      })
    })
    if (stage.error) {
      out.push({
        id: derivedId(run.id, 'stage', attemptId, stage.stage),
        runId: run.id,
        attemptId,
        category: 'agent_execution',
        severity: 'high',
        fingerprint: fingerprintOf(run.bindingId, 'agent_execution', {
          suite: stage.stage,
          name: 'stage',
          message: stage.error,
        }),
        fingerprintVersion: FINGERPRINT_VERSION,
        title: `${stage.stage} stage failed`,
        observation: firstLine(stage.error),
        inference: null,
        source: 'stage',
        executionId: null,
        resultId: null,
        eventId: null,
        resolution: 'open',
        resolvedBy: null,
        refinedBy: null,
        at,
      })
    }
    stage.denials.forEach((denial, index) => {
      out.push({
        id: derivedId(run.id, 'denial', attemptId, stage.stage, index, denial.ruleId, denial.target),
        runId: run.id,
        attemptId,
        category: 'policy_denial',
        severity: 'low',
        fingerprint: fingerprintOf(run.bindingId, 'policy_denial', {
          suite: stage.stage,
          name: denial.tool,
          message: denial.ruleId,
        }),
        fingerprintVersion: FINGERPRINT_VERSION,
        title: `${denial.tool} on ${denial.target || 'a target'} was denied`,
        observation: `Rule ${denial.ruleId} refused the action. This is the policy working as configured, not an application or test failure.`,
        inference: null,
        source: 'policy',
        executionId: null,
        resultId: null,
        eventId: null,
        resolution: 'open',
        resolvedBy: null,
        refinedBy: null,
        at: denial.at,
      })
    })
  }
  for (const attempt of run.attempts ?? []) addStageFailures(attempt.stage, attempt.id)
  for (const stage of run.stages) addStageFailures(stage, stage.attemptId ?? null)

  for (const call of coverage?.incompleteCalls ?? []) {
    out.push({
      id: derivedId(run.id, 'incomplete', call.callId),
      runId: run.id,
      attemptId: null,
      category: 'tower_system',
      severity: 'medium',
      fingerprint: fingerprintOf(run.bindingId, 'tower_system', {
        name: call.tool ?? 'tool',
        message: 'no completion recorded',
      }),
      fingerprintVersion: FINGERPRINT_VERSION,
      title: `${call.tool ?? 'A tool'} call has no recorded completion`,
      observation:
        'The call was allowed but no completion event arrived. It is incomplete, not known to have succeeded.',
      inference: null,
      source: 'capture',
      executionId: null,
      resultId: null,
      eventId: null,
      resolution: 'open',
      resolvedBy: null,
      refinedBy: null,
      at: run.startedAt,
    })
  }
  for (const producer of coverage?.producers ?? []) {
    for (const gap of producer.gaps) {
      out.push({
        id: derivedId(run.id, 'gap', producer.producerId, gap.from),
        runId: run.id,
        attemptId: null,
        category: 'tower_system',
        severity: 'medium',
        fingerprint: fingerprintOf(run.bindingId, 'tower_system', {
          name: 'sequence gap',
          message: 'events never arrived',
        }),
        fingerprintVersion: FINGERPRINT_VERSION,
        title: `Trace events ${gap.from}${gap.to !== gap.from ? `–${gap.to}` : ''} never arrived`,
        observation: `Producer ${producer.producerId} sent events on either side of this range, so they were produced but not received.`,
        inference: null,
        source: 'capture',
        executionId: null,
        resultId: null,
        eventId: null,
        resolution: 'open',
        resolvedBy: null,
        refinedBy: null,
        at: run.startedAt,
      })
    }
  }
  for (const receipt of receipts) {
    if (receipt.outcome !== 'rejected') continue
    out.push({
      id: derivedId(run.id, 'receipt', receipt.id),
      runId: run.id,
      attemptId: receipt.attemptId,
      category: 'evidence_ingestion',
      severity: 'medium',
      fingerprint: fingerprintOf(run.bindingId, 'evidence_ingestion', {
        name: receipt.format,
        message: receipt.reason,
      }),
      fingerprintVersion: FINGERPRINT_VERSION,
      title: `A ${receipt.format} report was rejected`,
      observation: receipt.reason ?? 'The report was rejected.',
      inference: null,
      source: 'ingestion',
      executionId: null,
      resultId: null,
      eventId: null,
      resolution: 'open',
      resolvedBy: null,
      refinedBy: null,
      at: receipt.receivedAt,
    })
  }

  // Link a command failure to the test failure that explains it.
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1))
}

export const isTestFailure = (status: TestResult['status']) => isFailing(status)
