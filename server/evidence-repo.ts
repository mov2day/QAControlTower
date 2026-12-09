import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type {
  ArtifactAvailability,
  ArtifactRecord,
  FailureCategory,
  FailureCluster,
  FailureRecord,
  IngestionReceipt,
  TestAttachment,
  TestExecution,
  TestResult,
  TestStatus,
} from '../src/types.js'
import type { HistoryRow } from './test-history.js'

type Row = Record<string, unknown>
const text = (value: unknown) => (value === null || value === undefined ? null : String(value))
const num = (value: unknown) => (value === null || value === undefined ? null : Number(value))

const artifactOf = (row: Row): ArtifactRecord => ({
  id: String(row.id),
  bindingId: String(row.binding_id),
  runId: String(row.run_id),
  attemptId: text(row.attempt_id),
  executionId: text(row.execution_id),
  testResultId: text(row.test_result_id),
  name: String(row.name),
  mime: String(row.mime),
  size: Number(row.size),
  sha256: String(row.sha256),
  originalSha256: text(row.original_sha256),
  origin: row.origin as ArtifactRecord['origin'],
  redaction: JSON.parse(String(row.redaction)),
  availability: row.availability as ArtifactAvailability,
  createdAt: String(row.created_at),
  createdBy: String(row.created_by),
  retainUntil: text(row.retain_until),
  expiredAt: text(row.expired_at),
})

const resultOf = (row: Row): TestResult => ({
  id: String(row.id),
  executionId: String(row.execution_id),
  runId: String(row.run_id),
  attemptId: text(row.attempt_id),
  suite: String(row.suite),
  name: String(row.name),
  file: text(row.file),
  project: text(row.project),
  browser: text(row.browser),
  parameters: row.parameters ? JSON.parse(String(row.parameters)) : null,
  identity: String(row.identity),
  retry: Number(row.retry),
  status: row.status as TestStatus,
  durationMs: num(row.duration_ms),
  errorMessage: text(row.error_message),
  errorStack: text(row.error_stack),
  errorKind: row.error_kind as TestResult['errorKind'],
  stdout: text(row.stdout),
  attachments: JSON.parse(String(row.attachments)) as TestAttachment[],
})

const executionOf = (row: Row): TestExecution => ({
  id: String(row.id),
  runId: String(row.run_id),
  attemptId: text(row.attempt_id),
  framework: String(row.framework),
  format: row.format as TestExecution['format'],
  formatVersion: String(row.format_version),
  parserVersion: String(row.parser_version),
  source: row.source as TestExecution['source'],
  importedBy: String(row.imported_by),
  importedAt: String(row.imported_at),
  receiptId: String(row.receipt_id),
  counts: JSON.parse(String(row.counts)),
})

export interface StoredFailure extends Omit<FailureRecord, 'resolution' | 'resolvedBy' | 'refinedBy'> {
  bindingId: string
}

const failureOf = (row: Row): StoredFailure => ({
  id: String(row.id),
  bindingId: String(row.binding_id),
  runId: String(row.run_id),
  attemptId: text(row.attempt_id),
  category: row.category as FailureCategory,
  severity: row.severity as FailureRecord['severity'],
  fingerprint: String(row.fingerprint),
  fingerprintVersion: Number(row.fingerprint_version),
  title: String(row.title),
  observation: String(row.observation),
  inference: text(row.inference),
  source: row.source as FailureRecord['source'],
  executionId: text(row.execution_id),
  resultId: text(row.result_id),
  eventId: text(row.event_id),
  at: String(row.at),
})

const receiptOf = (row: Row): IngestionReceipt => ({
  id: String(row.id),
  runId: String(row.run_id),
  attemptId: text(row.attempt_id),
  format: row.format as IngestionReceipt['format'],
  producer: String(row.producer),
  idempotencyKey: text(row.idempotency_key),
  payloadHash: String(row.payload_hash),
  parserVersion: String(row.parser_version),
  outcome: row.outcome as IngestionReceipt['outcome'],
  reason: text(row.reason),
  accepted: Number(row.accepted),
  rejected: Number(row.rejected),
  executionId: text(row.execution_id),
  receivedAt: String(row.received_at),
  context: JSON.parse(String(row.context)),
  warnings: JSON.parse(String(row.warnings)),
})

export interface ProducerCredential {
  id: string
  label: string
  bindingId: string
  runId: string
  attemptId: string | null
  createdBy: string
  createdAt: string
  expiresAt: string
  revokedAt: string | null
}

const credentialOf = (row: Row): ProducerCredential => ({
  id: String(row.id),
  label: String(row.label),
  bindingId: String(row.binding_id),
  runId: String(row.run_id),
  attemptId: text(row.attempt_id),
  createdBy: String(row.created_by),
  createdAt: String(row.created_at),
  expiresAt: String(row.expires_at),
  revokedAt: text(row.revoked_at),
})

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

export interface ResultFilter {
  attemptId?: string
  status?: TestStatus
  text?: string
  failingOnly?: boolean
}

/** Everything the Tower keeps about imported test evidence. Methods are synchronous so callers can group them in one transaction. */
export class EvidenceRepository {
  constructor(private readonly db: DatabaseSync) {}

  // --- artifacts --------------------------------------------------------------
  insertArtifact(artifact: ArtifactRecord & { storageKey: string }) {
    this.db
      .prepare(
        `INSERT INTO artifacts (id, binding_id, run_id, attempt_id, execution_id, test_result_id, name, mime, size, sha256, original_sha256, storage_key, origin, redaction, availability, created_at, created_by, retain_until, expired_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        artifact.id,
        artifact.bindingId,
        artifact.runId,
        artifact.attemptId,
        artifact.executionId,
        artifact.testResultId,
        artifact.name,
        artifact.mime,
        artifact.size,
        artifact.sha256,
        artifact.originalSha256,
        artifact.storageKey,
        artifact.origin,
        JSON.stringify(artifact.redaction),
        artifact.availability,
        artifact.createdAt,
        artifact.createdBy,
        artifact.retainUntil,
        artifact.expiredAt,
      )
  }

  linkArtifact(artifactId: string, executionId: string, testResultId: string) {
    this.db
      .prepare(
        'UPDATE artifacts SET execution_id = COALESCE(execution_id, ?), test_result_id = COALESCE(test_result_id, ?) WHERE id = ?',
      )
      .run(executionId, testResultId, artifactId)
  }

  artifact(id: string): (ArtifactRecord & { storageKey: string }) | null {
    const row = this.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id)
    return row ? { ...artifactOf(row), storageKey: String(row.storage_key) } : null
  }

  artifactBySha(runId: string, sha256: string): ArtifactRecord | null {
    const row = this.db
      .prepare(
        'SELECT * FROM artifacts WHERE run_id = ? AND (sha256 = ? OR original_sha256 = ?) ORDER BY created_at LIMIT 1',
      )
      .get(runId, sha256, sha256)
    return row ? artifactOf(row) : null
  }

  artifactsForRun(runId: string): ArtifactRecord[] {
    return this.db
      .prepare('SELECT * FROM artifacts WHERE run_id = ? ORDER BY created_at, id')
      .all(runId)
      .map(artifactOf)
  }

  runBytes(runId: string): number {
    return Number(
      this.db
        .prepare(
          "SELECT COALESCE(SUM(size), 0) AS n FROM artifacts WHERE run_id = ? AND availability = 'available'",
        )
        .get(runId)?.n ?? 0,
    )
  }

  /** Other artifacts that still point at the same stored bytes. */
  storageReferences(storageKey: string): number {
    return Number(
      this.db
        .prepare("SELECT COUNT(*) AS n FROM artifacts WHERE storage_key = ? AND availability = 'available'")
        .get(storageKey)?.n ?? 0,
    )
  }

  /** Whether any artifact row, whatever its state, names these bytes. */
  anyReference(storageKey: string): boolean {
    return (
      Number(
        this.db.prepare('SELECT COUNT(*) AS n FROM artifacts WHERE storage_key = ?').get(storageKey)?.n ?? 0,
      ) > 0
    )
  }

  setAvailability(id: string, availability: ArtifactAvailability, expiredAt: string | null = null) {
    this.db
      .prepare('UPDATE artifacts SET availability = ?, expired_at = ? WHERE id = ?')
      .run(availability, expiredAt, id)
  }

  // --- executions and results --------------------------------------------------
  insertExecution(execution: TestExecution) {
    this.db
      .prepare(
        `INSERT INTO test_executions (id, run_id, attempt_id, framework, format, format_version, parser_version, source, imported_by, imported_at, receipt_id, counts)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        execution.id,
        execution.runId,
        execution.attemptId,
        execution.framework,
        execution.format,
        execution.formatVersion,
        execution.parserVersion,
        execution.source,
        execution.importedBy,
        execution.importedAt,
        execution.receiptId,
        JSON.stringify(execution.counts),
      )
  }

  insertResults(results: TestResult[]) {
    const insert = this.db.prepare(
      `INSERT INTO test_results (id, execution_id, run_id, attempt_id, suite, name, file, project, browser, parameters, identity, retry, status, duration_ms, error_message, error_stack, error_kind, stdout, attachments, ordinal)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    results.forEach((result, ordinal) =>
      insert.run(
        result.id,
        result.executionId,
        result.runId,
        result.attemptId,
        result.suite,
        result.name,
        result.file,
        result.project,
        result.browser,
        result.parameters ? JSON.stringify(result.parameters) : null,
        result.identity,
        result.retry,
        result.status,
        result.durationMs,
        result.errorMessage,
        result.errorStack,
        result.errorKind,
        result.stdout,
        JSON.stringify(result.attachments),
        ordinal,
      ),
    )
  }

  executionsForRun(runId: string): TestExecution[] {
    return this.db
      .prepare('SELECT * FROM test_executions WHERE run_id = ? ORDER BY imported_at, id')
      .all(runId)
      .map(executionOf)
  }

  resultsForRun(
    runId: string,
    filter: ResultFilter = {},
    limit = 500,
    afterOrdinal = -1,
    executionId?: string,
  ): { results: TestResult[]; hasMore: boolean } {
    const clauses = ['run_id = ?']
    const params: (string | number)[] = [runId]
    if (executionId) {
      clauses.push('execution_id = ?')
      params.push(executionId)
    }
    if (filter.attemptId) {
      clauses.push('attempt_id = ?')
      params.push(filter.attemptId)
    }
    if (filter.status) {
      clauses.push('status = ?')
      params.push(filter.status)
    }
    if (filter.failingOnly) clauses.push("status IN ('failed','errored','timedOut','interrupted')")
    if (filter.text) {
      clauses.push(
        "(name LIKE ? ESCAPE '\\' OR suite LIKE ? ESCAPE '\\' OR error_message LIKE ? ESCAPE '\\')",
      )
      const like = `%${filter.text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
      params.push(like, like, like)
    }
    if (afterOrdinal >= 0) {
      clauses.push('ordinal > ?')
      params.push(afterOrdinal)
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM test_results WHERE ${clauses.join(' AND ')} ORDER BY execution_id, ordinal LIMIT ?`,
      )
      .all(...params, limit + 1)
    return { results: rows.slice(0, limit).map(resultOf), hasMore: rows.length > limit }
  }

  allResultsForRun(runId: string): TestResult[] {
    return this.db
      .prepare('SELECT * FROM test_results WHERE run_id = ? ORDER BY execution_id, ordinal')
      .all(runId)
      .map(resultOf)
  }

  result(id: string): TestResult | null {
    const row = this.db.prepare('SELECT * FROM test_results WHERE id = ?').get(id)
    return row ? resultOf(row) : null
  }

  // --- failures ----------------------------------------------------------------
  insertFailures(failures: StoredFailure[]) {
    const insert = this.db.prepare(
      `INSERT INTO failure_records (id, binding_id, run_id, attempt_id, category, severity, fingerprint, fingerprint_version, title, observation, inference, source, execution_id, result_id, event_id, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    for (const f of failures)
      insert.run(
        f.id,
        f.bindingId,
        f.runId,
        f.attemptId,
        f.category,
        f.severity,
        f.fingerprint,
        f.fingerprintVersion,
        f.title,
        f.observation,
        f.inference,
        f.source,
        f.executionId,
        f.resultId,
        f.eventId,
        f.at,
      )
  }

  failuresForRun(runId: string): StoredFailure[] {
    return this.db
      .prepare('SELECT * FROM failure_records WHERE run_id = ? ORDER BY at, id')
      .all(runId)
      .map(failureOf)
  }

  /** Every result of the given runs, lightest columns only: the raw material for history across runs. */
  resultsForRuns(runIds: string[]): HistoryRow[] {
    if (runIds.length === 0) return []
    return this.db
      .prepare(
        `SELECT run_id, identity, suite, name, file, retry, status, duration_ms FROM test_results
         WHERE run_id IN (SELECT value FROM json_each(?)) ORDER BY run_id, identity, retry`,
      )
      .all(JSON.stringify(runIds))
      .map((row) => ({
        runId: String(row.run_id),
        identity: String(row.identity),
        suite: String(row.suite),
        name: String(row.name),
        file: text(row.file),
        retry: Number(row.retry),
        status: String(row.status),
        durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
      }))
  }

  /** Failures of one repository grouped by fingerprint, the most widespread first. */
  failureClusters(bindingId: string, limit = 20): FailureCluster[] {
    const latest = this.db.prepare(
      'SELECT title, category, run_id FROM failure_records WHERE binding_id = ? AND fingerprint = ? ORDER BY at DESC, id DESC LIMIT 1',
    )
    return this.db
      .prepare(
        `SELECT fingerprint, COUNT(*) AS n, COUNT(DISTINCT run_id) AS runs, MIN(at) AS first_seen, MAX(at) AS last_seen
         FROM failure_records WHERE binding_id = ? GROUP BY fingerprint ORDER BY runs DESC, last_seen DESC LIMIT ?`,
      )
      .all(bindingId, limit)
      .map((row) => {
        const newest = latest.get(bindingId, String(row.fingerprint))
        return {
          fingerprint: String(row.fingerprint),
          category: String(newest?.category ?? 'unknown'),
          title: String(newest?.title ?? ''),
          occurrences: Number(row.n),
          runs: Number(row.runs),
          firstSeen: String(row.first_seen),
          lastSeen: String(row.last_seen),
          lastRunId: String(newest?.run_id ?? ''),
        }
      })
  }

  /** Other runs of the same repository that failed the same way. */
  fingerprintReach(bindingId: string, fingerprint: string): { runs: number; occurrences: number } {
    const row = this.db
      .prepare(
        'SELECT COUNT(DISTINCT run_id) AS runs, COUNT(*) AS n FROM failure_records WHERE binding_id = ? AND fingerprint = ?',
      )
      .get(bindingId, fingerprint)
    return { runs: Number(row?.runs ?? 0), occurrences: Number(row?.n ?? 0) }
  }

  // --- receipts -----------------------------------------------------------------
  insertReceipt(receipt: IngestionReceipt) {
    this.db
      .prepare(
        `INSERT INTO ingestion_receipts (id, run_id, attempt_id, format, producer, idempotency_key, payload_hash, parser_version, outcome, reason, accepted, rejected, execution_id, received_at, context, warnings)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        receipt.id,
        receipt.runId,
        receipt.attemptId,
        receipt.format,
        receipt.producer,
        receipt.idempotencyKey,
        receipt.payloadHash,
        receipt.parserVersion,
        receipt.outcome,
        receipt.reason,
        receipt.accepted,
        receipt.rejected,
        receipt.executionId,
        receipt.receivedAt,
        JSON.stringify(receipt.context),
        JSON.stringify(receipt.warnings),
      )
  }

  receiptByKey(runId: string, key: string): IngestionReceipt | null {
    const row = this.db
      .prepare('SELECT * FROM ingestion_receipts WHERE run_id = ? AND idempotency_key = ?')
      .get(runId, key)
    return row ? receiptOf(row) : null
  }

  receiptsForRun(runId: string): IngestionReceipt[] {
    return this.db
      .prepare('SELECT * FROM ingestion_receipts WHERE run_id = ? ORDER BY received_at, id')
      .all(runId)
      .map(receiptOf)
  }

  // --- producer credentials -----------------------------------------------------
  createCredential(
    input: {
      label: string
      bindingId: string
      runId: string
      attemptId: string | null
      createdBy: string
      ttlMinutes: number
    },
    now = new Date(),
  ) {
    const token = `ctp_${randomBytes(24).toString('base64url')}`
    const credential: ProducerCredential = {
      id: `cred_${randomUUID().slice(0, 10)}`,
      label: input.label,
      bindingId: input.bindingId,
      runId: input.runId,
      attemptId: input.attemptId,
      createdBy: input.createdBy,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + input.ttlMinutes * 60_000).toISOString(),
      revokedAt: null,
    }
    this.db
      .prepare(
        'INSERT INTO ingestion_credentials (id, token_hash, label, binding_id, run_id, attempt_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        credential.id,
        hashToken(token),
        credential.label,
        credential.bindingId,
        credential.runId,
        credential.attemptId,
        credential.createdBy,
        credential.createdAt,
        credential.expiresAt,
      )
    return { token, credential }
  }

  /** Looks a token up; expired and revoked credentials do not authenticate. */
  authenticate(token: string, now = new Date()): ProducerCredential | null {
    const row = this.db
      .prepare('SELECT * FROM ingestion_credentials WHERE token_hash = ?')
      .get(hashToken(token))
    if (!row) return null
    const credential = credentialOf(row)
    if (credential.revokedAt || Date.parse(credential.expiresAt) < now.getTime()) return null
    return credential
  }

  credentialsForRun(runId: string): ProducerCredential[] {
    return this.db
      .prepare('SELECT * FROM ingestion_credentials WHERE run_id = ? ORDER BY created_at')
      .all(runId)
      .map(credentialOf)
  }

  revokeCredential(id: string, runId: string, now = new Date()): boolean {
    const result = this.db
      .prepare(
        'UPDATE ingestion_credentials SET revoked_at = ? WHERE id = ? AND run_id = ? AND revoked_at IS NULL',
      )
      .run(now.toISOString(), id, runId)
    return Number(result.changes) > 0
  }
}
