import { createHash } from 'node:crypto'
import type {
  ArtifactView,
  AuditRecord,
  AuditVerificationReport,
  FailureRecord,
  IngestionReceipt,
  RetentionPolicy,
  Run,
  RunLedger,
  RunSnapshot,
  StageAttempt,
  TestExecution,
  TestResult,
  TowerState,
  TraceCoverage,
  TraceEvent,
} from '../src/types.js'
import { auditDigest } from './audit.js'
import type { ArtifactStore } from './artifact-store.js'
import type { AuditRepository } from './audit-repo.js'
import type { EvidenceRepository } from './evidence-repo.js'
import { buildFailures } from './failures.js'
import { canonicalJson, sha256 } from './hash.js'
import { buildRunLedger } from './ledger.js'
import type { TraceRepository } from './trace-repo.js'

/** Trace events included in the file; the digest below covers every event, included or not. */
export const EXPORT_TRACE_CAP = 20_000

export interface EvidenceBundleV2 {
  schema: 2
  generatedAt: string
  /** The exports are fixed snapshots: nothing recorded after these positions is in the bundle. */
  cutoff: { auditSeq: number | null; traceSeq: number | null }
  run: Pick<
    Run,
    | 'id'
    | 'task'
    | 'status'
    | 'startedAt'
    | 'endedAt'
    | 'escalation'
    | 'repairs'
    | 'bindingId'
    | 'repositoryName'
    | 'repositoryPath'
    | 'policyVersion'
  >
  /** Taken when the run started; absent for runs recorded before snapshots existed. */
  snapshot: { available: boolean; hash: string | null; value: RunSnapshot | null }
  /** Approved repo-memory ids and content hash this run was shown; null when none applied. */
  memory: Run['memory'] | null
  stages: Run['stages']
  attempts: StageAttempt[]
  /** Stages chosen, every attempt and review round, and runtime-reported token usage. */
  ledger: RunLedger
  audit: AuditRecord[]
  auditChain: AuditVerificationReport
  trace: { total: number; included: number; truncated: boolean; digest: string; events: TraceEvent[] }
  coverage: TraceCoverage
  tests: { executions: TestExecution[]; results: TestResult[] }
  failures: FailureRecord[]
  artifacts: ArtifactView[]
  receipts: IngestionReceipt[]
  retention: { policy: RetentionPolicy | null; auditDeletion: 'never' }
  /** What this record cannot show, stated so a reader does not have to infer it. */
  limits: string[]
  integrity: { algorithm: 'sha256'; digest: string }
}

export interface ExportDeps {
  state: TowerState
  audit: AuditRepository
  trace: TraceRepository
  evidence: EvidenceRepository
  artifacts: ArtifactStore
}

const LIMITS = [
  'The audit chain is tamper-evident, not tamper-proof: it shows that stored events were not changed, and cannot show that the newest events were deleted unless the chain head is compared with one you trusted earlier.',
  'A checksum shows that an artifact is unchanged since it was stored; it does not show that its content is true or complete.',
  'Passing test results are supporting evidence. They did not decide this run’s outcome or satisfy any review.',
  'Hidden model reasoning is never captured.',
  'Token figures are what the runtime reported; "unknown" means it reported none, not that nothing was spent. Context sizes are estimates (characters ÷ 4).',
]

export async function buildEvidenceV2(
  deps: ExportDeps,
  runId: string,
  now = new Date(),
): Promise<EvidenceBundleV2 | null> {
  const run = deps.state.runs.find((entry) => entry.id === runId)
  if (!run) return null

  // Audit events for the run, from the durable log rather than the recent window.
  const audit: AuditRecord[] = []
  let cursor: number | null = null
  do {
    const page = deps.audit.query({ runId }, cursor, 500)
    audit.push(...page.events)
    cursor = page.nextCursor
  } while (cursor !== null)
  audit.reverse()
  const chain = deps.audit.verify()

  // The digest covers every trace event; the file carries up to the cap.
  const events: TraceEvent[] = []
  const digest = createHash('sha256')
  let total = 0
  let lastSeq: number | null = null
  for (let after = 0; ;) {
    const page = deps.trace.forRun(runId, {}, after, 200)
    for (const event of page.events) {
      digest.update(canonicalJson(event))
      total += 1
      lastSeq = event.seq
      if (events.length < EXPORT_TRACE_CAP) events.push(event)
    }
    if (!page.hasMore || page.nextAfter === null) break
    after = page.nextAfter
  }

  const coverage = deps.trace.coverage(runId)
  const executions = deps.evidence.executionsForRun(runId)
  const results = deps.evidence.allResultsForRun(runId)
  const receipts = deps.evidence.receiptsForRun(runId)
  const failures = buildFailures({
    run,
    stored: deps.evidence.failuresForRun(runId),
    results,
    receipts,
    coverage,
  })
  const artifacts: ArtifactView[] = await Promise.all(
    deps.evidence.artifactsForRun(runId).map(async (record) => ({
      ...record,
      integrity:
        record.availability === 'available'
          ? (await deps.artifacts.verify(record.sha256))
            ? ('intact' as const)
            : ('mismatch' as const)
          : ('not_kept' as const),
    })),
  )

  const body = {
    schema: 2 as const,
    generatedAt: now.toISOString(),
    cutoff: { auditSeq: audit.at(-1)?.seq ?? null, traceSeq: lastSeq },
    run: {
      id: run.id,
      task: run.task,
      status: run.status,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      escalation: run.escalation,
      repairs: run.repairs,
      bindingId: run.bindingId,
      repositoryName: run.repositoryName,
      repositoryPath: run.repositoryPath,
      policyVersion: run.policyVersion,
    },
    snapshot: {
      available: Boolean(run.snapshot),
      hash: run.snapshot?.hash ?? null,
      value: run.snapshot ?? null,
    },
    memory: run.memory ?? null,
    stages: run.stages,
    attempts: run.attempts ?? [],
    ledger: buildRunLedger(run),
    audit,
    auditChain: chain,
    trace: {
      total,
      included: events.length,
      truncated: total > events.length,
      digest: digest.digest('hex'),
      events,
    },
    coverage,
    tests: { executions, results },
    failures,
    artifacts,
    receipts,
    retention: { policy: deps.state.settings.retention ?? null, auditDeletion: 'never' as const },
    limits: LIMITS,
  }
  return { ...body, integrity: { algorithm: 'sha256', digest: sha256(canonicalJson(body)) } }
}

export interface BundleVerification {
  /** The file is exactly what was exported. Says nothing about whether its contents are true. */
  digest: { ok: boolean }
  /** The audit events hash correctly and link to each other where they are consecutive in the log. */
  chain: {
    ok: boolean
    problems: string[]
    head: { seq: number; hash: string } | null
    matchesTrustedHead: boolean | null
  }
  /** Artifact bytes still match their recorded hashes (only checked where the bytes were supplied). */
  artifacts: { ok: boolean; checked: number; mismatched: string[]; missing: string[]; notKept: string[] }
  /** Whether the record is complete enough to rely on, with each reason it is not. */
  coverage: { complete: boolean; reasons: string[] }
}

export async function verifyBundleV2(
  bundle: EvidenceBundleV2,
  options: {
    /** Returns the SHA-256 of an artifact’s bytes, or null when they are not available to check. */
    artifactHash?: (artifact: ArtifactView) => Promise<string | null>
    trustedHead?: { seq: number; hash: string } | null
  } = {},
): Promise<BundleVerification> {
  const { integrity, ...body } = bundle
  const digestOk = sha256(canonicalJson(body)) === integrity.digest

  const problems: string[] = []
  let previous: AuditRecord | null = null
  for (const event of bundle.audit) {
    if (event.hash) {
      if (auditDigest(event.prevHash ?? '', event) !== event.hash)
        problems.push(`${event.id}: content does not match its hash`)
      if (previous?.hash && event.seq === previous.seq + 1 && event.prevHash !== previous.hash)
        problems.push(`${event.id}: does not link to the event before it`)
    } else if (previous?.hash) {
      problems.push(`${event.id}: unchained event after the chain began`)
    }
    previous = event
  }
  if (!bundle.auditChain.ok) problems.push(...bundle.auditChain.problems.map((problem) => `log: ${problem}`))
  const head = bundle.auditChain.head
    ? { seq: bundle.auditChain.head.seq, hash: bundle.auditChain.head.hash }
    : null
  const matchesTrustedHead = options.trustedHead
    ? head !== null &&
      head.seq >= options.trustedHead.seq &&
      (head.seq === options.trustedHead.seq ? head.hash === options.trustedHead.hash : true)
    : null
  if (matchesTrustedHead === false)
    problems.push('The chain head does not continue from the head you trusted earlier.')

  const mismatched: string[] = []
  const missing: string[] = []
  const notKept: string[] = []
  let checked = 0
  for (const artifact of bundle.artifacts) {
    if (artifact.availability !== 'available') {
      notKept.push(artifact.id)
      continue
    }
    if (!options.artifactHash) continue
    const actual = await options.artifactHash(artifact)
    if (actual === null) missing.push(artifact.id)
    else {
      checked += 1
      if (actual !== artifact.sha256) mismatched.push(artifact.id)
    }
  }

  const reasons: string[] = []
  const { coverage } = bundle
  if (!bundle.snapshot.available)
    reasons.push('The run has no configuration snapshot (it predates snapshots).')
  if (coverage.total === 0) reasons.push('No trace events were captured.')
  if (coverage.incompleteCalls.length > 0)
    reasons.push(`${coverage.incompleteCalls.length} call(s) have no recorded completion.`)
  for (const producer of coverage.producers) {
    if (producer.gaps.length > 0)
      reasons.push(
        `Producer ${producer.producerId} has ${producer.gaps.length} undeclared gap(s) in its event sequence.`,
      )
    if (producer.declaredLost.length > 0)
      reasons.push(`Producer ${producer.producerId} reported ${producer.declaredLost.length} lost range(s).`)
  }
  if (coverage.unresolved > 0)
    reasons.push(`${coverage.unresolved} event(s) could not be attributed to an attempt.`)
  if (coverage.retention)
    reasons.push(
      `${coverage.retention.deleted} trace event(s) were removed under the retention policy (events before ${coverage.retention.before}).`,
    )
  if (bundle.trace.truncated)
    reasons.push(
      `The file carries ${bundle.trace.included} of ${bundle.trace.total} trace events; the digest covers all of them.`,
    )
  if (notKept.length > 0)
    reasons.push(`${notKept.length} artifact(s) are no longer kept (expired); only their records remain.`)
  const missingAttachments = bundle.tests.results.reduce(
    (count, result) => count + result.attachments.filter((a) => a.missing).length,
    0,
  )
  if (missingAttachments > 0)
    reasons.push(`${missingAttachments} test attachment(s) were named by a report but never supplied.`)
  if (bundle.receipts.some((receipt) => receipt.outcome === 'rejected'))
    reasons.push('At least one submitted report was rejected.')
  if (bundle.auditChain.retentionBoundary)
    reasons.push(
      'The audit log starts mid-chain: earlier history was trimmed before durable storage existed.',
    )
  if (bundle.auditChain.unchained > 0)
    reasons.push(`${bundle.auditChain.unchained} older audit event(s) predate hash chaining.`)
  if (bundle.auditChain.missingRanges.length > 0) reasons.push('Audit entries are missing from storage.')

  return {
    digest: { ok: digestOk },
    chain: { ok: problems.length === 0, problems, head, matchesTrustedHead },
    artifacts: { ok: mismatched.length === 0 && missing.length === 0, checked, mismatched, missing, notKept },
    coverage: { complete: reasons.length === 0, reasons },
  }
}
