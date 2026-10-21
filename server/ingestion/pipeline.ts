import { createHash, randomUUID } from 'node:crypto'
import type {
  ArtifactRecord,
  EvidenceFormat,
  IngestionReceipt,
  Run,
  TestAttachment,
  TestExecution,
  TestResult,
  TestStatus,
  TowerState,
} from '../../src/types.js'
import { appendAudit } from '../audit.js'
import {
  ArtifactRejected,
  ArtifactStore,
  resolveUnderRoots,
  safeName,
  type StoredArtifact,
} from '../artifact-store.js'
import type { EvidenceRepository, StoredFailure } from '../evidence-repo.js'
import { severityFor } from '../failures.js'
import type { StateStore } from '../store.js'
import type { TraceRepository } from '../trace-repo.js'
import {
  FINGERPRINT_VERSION,
  IngestionError,
  categoryOf,
  fingerprintOf,
  identityOf,
  isFailing,
  parseReport,
  type AttachmentRef,
  type NormalizedReport,
} from './index.js'
import { readFile } from 'node:fs/promises'

export const LIMITS = {
  /** Report body (JSON or XML) in bytes. */
  reportBytes: 20 * 1024 * 1024,
  artifactBytes: 100 * 1024 * 1024,
  runArtifactBytes: 1024 * 1024 * 1024,
  inlineBytes: 2 * 1024 * 1024,
}

export interface ManifestEntry {
  /** The path as written in the report. */
  path: string
  sha256?: string
  artifactId?: string
  /** A file under a configured evidence folder, for the Tower to read itself (owner-authorised imports only). */
  localPath?: string
}

export interface Submitter {
  kind: 'manual' | 'producer'
  id: string
  name: string
  role: string | null
  actor: string
}

export interface IngestInput {
  run: Run
  format: EvidenceFormat
  body: string
  attemptId: string | null
  manifest: ManifestEntry[]
  idempotencyKey: string | null
  submitter: Submitter
}

export interface IngestDeps {
  store: StateStore<TowerState>
  evidence: EvidenceRepository
  artifacts: ArtifactStore
  trace: TraceRepository
  evidenceRoots: string[]
  /** When a new artifact should expire, from the retention policy in force. */
  retainUntil?: (createdAt: string) => string | null
}

export class IngestionRejected extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 | 413 | 415 | 422 | 507 = 422,
    readonly receipt: IngestionReceipt | null = null,
  ) {
    super(message)
    this.name = 'IngestionRejected'
  }
}

export interface IngestOutcome {
  receipt: IngestionReceipt
  execution: TestExecution | null
  replay: boolean
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

/** The run as the evidence found it, kept on the receipt so late reports are never read as earlier ones. */
function contextOf(run: Run): IngestionReceipt['context'] {
  return {
    runStatus: run.status,
    runEnded: run.endedAt !== null,
    reviewsAtReceipt: run.stages.map((stage) => ({
      stage: stage.stage,
      autoReview: stage.autoReviews?.at(-1)?.verdict ?? null,
      human: stage.review?.decision ?? null,
    })),
  }
}

/** Attempt ids that belong to this run, current or superseded. */
export const attemptIdsOf = (run: Run): Set<string> =>
  new Set([
    ...(run.attempts ?? []).map((a) => a.id),
    ...run.stages.flatMap((s) => (s.attemptId ? [s.attemptId] : [])),
  ])

interface PreparedArtifact {
  record: ArtifactRecord & { storageKey: string }
  /** The report-side reference this artifact answers. */
  forAttachment: string
  /** False when the attachment resolved to an artifact uploaded earlier; only new ones are inserted. */
  created: boolean
}

/**
 * Takes a submitted report from bytes to stored, linked, auditable evidence. Either everything is
 * committed together (receipt, results, artifacts, failures, audit and trace) or nothing is: a
 * rejected report leaves only a receipt, and never changes the run's outcome.
 */
export async function ingestReport(deps: IngestDeps, input: IngestInput): Promise<IngestOutcome> {
  const { run, submitter } = input
  const payloadHash = sha256(
    [input.format, input.attemptId ?? '', input.body, JSON.stringify(input.manifest)].join('\u0000'),
  )
  const key = input.idempotencyKey ?? `auto:${payloadHash}`

  const earlier = deps.evidence.receiptByKey(run.id, key)
  if (earlier) {
    if (earlier.payloadHash !== payloadHash) {
      throw new IngestionRejected(
        'That idempotency key was already used for different content. Use a new key.',
        409,
      )
    }
    const execution = earlier.executionId
      ? (deps.evidence.executionsForRun(run.id).find((entry) => entry.id === earlier.executionId) ?? null)
      : null
    return { receipt: earlier, execution, replay: true }
  }

  if (Buffer.byteLength(input.body) > LIMITS.reportBytes) {
    throw new IngestionRejected(
      `The report is larger than ${Math.round(LIMITS.reportBytes / 1024 / 1024)} MB.`,
      413,
    )
  }
  if (input.attemptId && !attemptIdsOf(run).has(input.attemptId)) {
    throw new IngestionRejected('That attempt does not belong to this run.', 400)
  }

  let report: NormalizedReport
  try {
    report = parseReport(input.format, input.body)
  } catch (error) {
    if (!(error instanceof IngestionError)) throw error
    const receipt = await recordRejection(deps, input, payloadHash, key, error.message)
    throw new IngestionRejected(error.message, error.code === 'too_large' ? 413 : 422, receipt)
  }

  let prepared: Map<string, PreparedArtifact>
  const notices: string[] = []
  try {
    prepared = await prepareArtifacts(deps, input, report, notices)
  } catch (error) {
    if (!(error instanceof ArtifactRejected)) throw error
    const receipt = await recordRejection(deps, input, payloadHash, key, error.message)
    throw new IngestionRejected(error.message, error.status === 400 ? 422 : error.status, receipt)
  }

  const now = new Date()
  const executionId = `exe_${randomUUID().slice(0, 10)}`
  const receiptId = `rcpt_${randomUUID().slice(0, 10)}`
  const results: TestResult[] = report.tests.map((test) => ({
    id: `tr_${randomUUID().slice(0, 12)}`,
    executionId,
    runId: run.id,
    attemptId: input.attemptId,
    suite: test.suite,
    name: test.name,
    file: test.file,
    project: test.project,
    browser: test.browser,
    parameters: test.parameters,
    identity: identityOf({
      project: test.project,
      suite: test.suite,
      name: test.name,
      parameters: test.parameters,
    }),
    retry: test.retry,
    status: test.status,
    durationMs: test.durationMs,
    errorMessage: test.errorMessage,
    errorStack: test.errorStack,
    errorKind: test.errorKind,
    stdout: test.stdout,
    attachments: test.attachments.map((ref, index): TestAttachment => {
      const answer = prepared.get(attachmentKey(test, ref, index))
      return {
        name: ref.name,
        contentType: ref.contentType,
        role: ref.role,
        artifactId: answer?.record.id ?? null,
        missing: answer ? null : missingReason(ref),
      }
    }),
  }))

  const counts = {
    total: results.length,
    passed: 0,
    failed: 0,
    skipped: 0,
    errored: 0,
    timedOut: 0,
    interrupted: 0,
  } as TestExecution['counts']
  for (const result of results) counts[result.status as TestStatus] += 1

  // One failure record per test that ended failing; earlier tries stay visible as results.
  const finals = new Map<string, TestResult>()
  for (const result of results) {
    const seen = finals.get(result.identity)
    if (!seen || result.retry > seen.retry) finals.set(result.identity, result)
  }
  const failures: StoredFailure[] = []
  for (const result of finals.values()) {
    if (!isFailing(result.status)) continue
    const category = categoryOf(result)
    const tries = results.filter((entry) => entry.identity === result.identity).length
    failures.push({
      id: `fr_${randomUUID().slice(0, 12)}`,
      bindingId: run.bindingId,
      runId: run.id,
      attemptId: input.attemptId,
      category,
      severity: severityFor(category),
      fingerprint: fingerprintOf(run.bindingId, category, {
        project: result.project,
        suite: result.suite,
        name: result.name,
        message: result.errorMessage,
      }),
      fingerprintVersion: FINGERPRINT_VERSION,
      title: `${result.suite ? `${result.suite} › ` : ''}${result.name}${result.project ? ` [${result.project}]` : ''}`,
      observation:
        `${result.status === 'timedOut' ? 'The test timed out' : result.status === 'errored' ? 'The test errored' : 'The test failed'}` +
        `${tries > 1 ? ` on all ${tries} tries` : ''}: ${(result.errorMessage ?? 'no message was reported').split('\n')[0].slice(0, 240)}`,
      inference:
        category === 'test_environment'
          ? 'The error text matches a connectivity or browser-launch pattern, which points at the environment rather than the application. That is a reading of the message, not a diagnosis.'
          : null,
      source: 'test',
      executionId,
      resultId: result.id,
      eventId: null,
      at: now.toISOString(),
    })
  }

  const execution: TestExecution = {
    id: executionId,
    runId: run.id,
    attemptId: input.attemptId,
    framework: report.framework,
    format: input.format,
    formatVersion: report.formatVersion,
    parserVersion: report.parserVersion,
    source: submitter.kind,
    importedBy: submitter.actor,
    importedAt: now.toISOString(),
    receiptId,
    counts,
  }
  const receipt: IngestionReceipt = {
    id: receiptId,
    runId: run.id,
    attemptId: input.attemptId,
    format: input.format,
    producer: submitter.actor,
    idempotencyKey: key,
    payloadHash,
    parserVersion: report.parserVersion,
    outcome: 'accepted',
    reason: null,
    accepted: results.length,
    rejected: 0,
    executionId,
    receivedAt: now.toISOString(),
    context: contextOf(run),
    warnings: [...report.warnings, ...notices],
  }

  const late = run.endedAt !== null || run.stages.some((stage) => stage.review !== null)
  const failing = failures.length
  const missing = results.reduce(
    (total, result) => total + result.attachments.filter((a) => a.missing).length,
    0,
  )

  try {
    await deps.store.commit(
      (state) => {
        appendAudit(state, {
          actor: submitter.actor,
          actorId: submitter.id,
          actorRole: submitter.role ?? undefined,
          correlationId: receiptId,
          attemptId: input.attemptId ?? undefined,
          kind: 'system',
          title: `Test evidence imported (${input.format})`,
          detail: `${results.length} result(s), ${failing} failing test(s), ${prepared.size} artifact(s)${missing ? `, ${missing} attachment(s) missing` : ''}.${late ? ' Received after the run finished or was reviewed; earlier decisions did not have it.' : ''}`,
          bindingId: run.bindingId,
          runId: run.id,
          stage: null,
          policyVersion: run.policyVersion,
          ruleId: 'EVIDENCE-IMPORTED',
          refs: [receiptId, executionId],
        })
      },
      () => {
        deps.evidence.insertReceipt(receipt)
        deps.evidence.insertExecution(execution)
        for (const artifact of prepared.values()) {
          if (artifact.created) deps.evidence.insertArtifact({ ...artifact.record, executionId })
        }
        deps.evidence.insertResults(results)
        for (const result of results) {
          for (const attachment of result.attachments) {
            if (attachment.artifactId)
              deps.evidence.linkArtifact(attachment.artifactId, executionId, result.id)
          }
        }
        deps.evidence.insertFailures(failures)
        deps.trace.recordTower({
          category: 'evidence',
          status: failing > 0 ? 'info' : 'completed',
          summary: `${input.format} results imported: ${results.length} result(s), ${failing} failing test(s)${late ? ' (received late)' : ''}`,
          bindingId: run.bindingId,
          runId: run.id,
          attemptId: input.attemptId,
          source: submitter.kind === 'producer' ? 'ingestion' : 'operator',
          payload: {
            receiptId,
            executionId,
            late,
            missingAttachments: missing,
            runStatusAtReceipt: run.status,
          },
        })
      },
    )
  } catch (error) {
    // Nothing was committed; the bytes already placed in the store are unreferenced and swept later.
    throw error
  }
  return { receipt, execution, replay: false }
}

async function recordRejection(
  deps: IngestDeps,
  input: IngestInput,
  payloadHash: string,
  key: string,
  reason: string,
): Promise<IngestionReceipt> {
  const receipt: IngestionReceipt = {
    id: `rcpt_${randomUUID().slice(0, 10)}`,
    runId: input.run.id,
    attemptId: input.attemptId,
    format: input.format,
    producer: input.submitter.actor,
    idempotencyKey: key,
    payloadHash,
    parserVersion: '1',
    outcome: 'rejected',
    reason,
    accepted: 0,
    rejected: 1,
    executionId: null,
    receivedAt: new Date().toISOString(),
    context: contextOf(input.run),
    warnings: [],
  }
  await deps.store.commit(
    (state) => {
      appendAudit(state, {
        actor: input.submitter.actor,
        actorId: input.submitter.id,
        actorRole: input.submitter.role ?? undefined,
        correlationId: receipt.id,
        kind: 'review',
        title: `Test evidence rejected (${input.format})`,
        detail: reason,
        bindingId: input.run.bindingId,
        runId: input.run.id,
        stage: null,
        policyVersion: input.run.policyVersion,
        ruleId: 'EVIDENCE-REJECTED',
        refs: [receipt.id],
      })
    },
    () => {
      deps.evidence.insertReceipt(receipt)
      deps.trace.recordTower({
        category: 'evidence',
        status: 'failed',
        summary: `${input.format} report rejected: ${reason.slice(0, 200)}`,
        bindingId: input.run.bindingId,
        runId: input.run.id,
        attemptId: input.attemptId,
        source: input.submitter.kind === 'producer' ? 'ingestion' : 'operator',
        payload: { receiptId: receipt.id },
      })
    },
  )
  return receipt
}

const attachmentKey = (
  test: { suite: string; name: string; project: string | null; retry: number },
  ref: AttachmentRef,
  index: number,
) => `${test.project ?? ''}|${test.suite}|${test.name}|${test.retry}|${index}|${ref.name}`

const missingReason = (ref: AttachmentRef): string =>
  ref.path
    ? `The report names ${ref.path}, but no file was supplied for it.`
    : ref.sha256 || ref.artifactId
      ? 'No uploaded artifact matches the reference in the report.'
      : 'The attachment carried no content or reference.'

/**
 * Resolves every attachment reference to stored bytes. Nothing is fetched from a URL or path the
 * report names: content comes from earlier uploads of this run, a manifest hash, an embedded body,
 * or a file under a configured evidence folder that an authorised person pointed at.
 */
async function prepareArtifacts(
  deps: IngestDeps,
  input: IngestInput,
  report: NormalizedReport,
  notices: string[],
): Promise<Map<string, PreparedArtifact>> {
  const prepared = new Map<string, PreparedArtifact>()
  const byManifest = new Map(input.manifest.map((entry) => [entry.path, entry]))
  const now = new Date().toISOString()
  const committed = new Map<string, StoredArtifact>()
  let usedBytes = deps.evidence.runBytes(input.run.id)

  const existing = (ref: AttachmentRef, manifest?: ManifestEntry): ArtifactRecord | null => {
    const artifactId = ref.artifactId ?? manifest?.artifactId
    if (artifactId) {
      const found = deps.evidence.artifact(artifactId)
      return found && found.runId === input.run.id ? found : null
    }
    const hash = ref.sha256 ?? manifest?.sha256
    return hash ? deps.evidence.artifactBySha(input.run.id, hash.toLowerCase()) : null
  }

  const create = async (
    staged: Awaited<ReturnType<ArtifactStore['stageBuffer']>>,
    ref: AttachmentRef,
    origin: ArtifactRecord['origin'],
    declaredHash?: string | null,
  ): Promise<ArtifactRecord & { storageKey: string }> => {
    await deps.artifacts.ensureSpace(staged.size).catch(async (error) => {
      await deps.artifacts.discard(staged)
      throw error
    })
    usedBytes += staged.size
    if (usedBytes > LIMITS.runArtifactBytes) {
      await deps.artifacts.discard(staged)
      throw new ArtifactRejected('This run has reached its artifact storage limit.', 413)
    }
    const stored =
      committed.get(staged.sha256) ??
      (await deps.artifacts.commit(staged, { mime: ref.contentType, sha256: declaredHash ?? null }))
    committed.set(staged.sha256, stored)
    return {
      id: `art_${randomUUID().slice(0, 12)}`,
      bindingId: input.run.bindingId,
      runId: input.run.id,
      attemptId: input.attemptId,
      executionId: null,
      testResultId: null,
      name: safeName(ref.name),
      mime: stored.mime,
      size: stored.size,
      sha256: stored.sha256,
      originalSha256: stored.originalSha256,
      origin,
      redaction: stored.redaction,
      availability: 'available',
      createdAt: now,
      createdBy: input.submitter.actor,
      retainUntil: deps.retainUntil?.(now) ?? null,
      expiredAt: null,
      storageKey: stored.storageKey,
    }
  }

  for (const test of report.tests) {
    for (const [index, ref] of test.attachments.entries()) {
      const key = attachmentKey(test, ref, index)
      const manifest = ref.path ? byManifest.get(ref.path) : undefined
      const found = existing(ref, manifest)
      if (found) {
        prepared.set(key, {
          record: { ...found, storageKey: deps.evidence.artifact(found.id)?.storageKey ?? found.sha256 },
          forAttachment: key,
          created: false,
        })
        continue
      }
      try {
        if (ref.inlineBase64) {
          const bytes = Buffer.from(ref.inlineBase64, 'base64')
          if (bytes.length > LIMITS.inlineBytes)
            throw new ArtifactRejected(
              `Embedded attachment "${ref.name}" is larger than ${LIMITS.inlineBytes / 1024 / 1024} MB; upload it separately.`,
              413,
            )
          const staged = await deps.artifacts.stageBuffer(bytes, LIMITS.inlineBytes)
          prepared.set(key, {
            record: await create(staged, ref, 'inline'),
            forAttachment: key,
            created: true,
          })
        } else if (manifest?.localPath) {
          if (input.submitter.kind !== 'manual')
            throw new ArtifactRejected(
              'Only a signed-in operator can ask the Tower to read a local evidence file.',
              400,
            )
          const path = await resolveUnderRoots(deps.evidenceRoots, manifest.localPath)
          const bytes = await readFile(path)
          const staged = await deps.artifacts.stageBuffer(bytes, LIMITS.artifactBytes)
          prepared.set(key, {
            record: await create(
              { ...staged },
              { ...ref, name: ref.name || manifest.localPath },
              'local',
              manifest.sha256 ?? ref.sha256 ?? null,
            ),
            forAttachment: key,
            created: true,
          })
        }
      } catch (error) {
        // An attachment that cannot be kept is recorded as missing with the reason; the results still import.
        if (error instanceof ArtifactRejected && error.status !== 413 && error.status !== 507) {
          notices.push(`Attachment "${ref.name}" was not kept: ${error.message}`)
          continue
        }
        throw error
      }
    }
  }
  return prepared
}
