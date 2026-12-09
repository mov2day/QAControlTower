import { useEffect, useState } from 'react'
import { api } from '../../api'
import { buildManifest, type UploadedFile } from '../../lib/manifest'
import { can } from '../../lib/permissions'
import type { IngestionReceipt, ProducerCredentialInfo, Role } from '../../types'
import type { AttemptInfo } from '../../lib/trace'

interface Props {
  runId: string
  role: Role
  attempts: AttemptInfo[]
  refreshKey: string
  onImported: () => void
}

type Format = 'generic' | 'junit' | 'playwright'

export function ImportsView({ runId, role, attempts, refreshKey, onImported }: Props) {
  const [receipts, setReceipts] = useState<IngestionReceipt[] | null>(null)
  const [credentials, setCredentials] = useState<ProducerCredentialInfo[]>([])
  const [error, setError] = useState<string | null>(null)
  const [format, setFormat] = useState<Format>('playwright')
  const [attemptId, setAttemptId] = useState('')
  const [report, setReport] = useState<File | null>(null)
  const [attachments, setAttachments] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [label, setLabel] = useState('')
  const [reason, setReason] = useState('')
  const [issued, setIssued] = useState<string | null>(null)
  const allowed = can(role, 'run:ingest')

  const load = () =>
    api
      .runImports(runId)
      .then((next) => setReceipts(next.receipts))
      .catch((caught) => setError(caught instanceof Error ? caught.message : 'Could not load imports.'))

  useEffect(() => {
    void load()
    if (can(role, 'run:ingest')) {
      api
        .credentials(runId)
        .then((next) => setCredentials(next.credentials))
        .catch(() => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, refreshKey])

  const submit = async () => {
    if (!report || busy) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const text = await report.text()
      let parsed: unknown = text
      if (format !== 'junit') {
        try {
          parsed = JSON.parse(text)
        } catch {
          throw new Error('That file is not valid JSON.')
        }
      }
      const uploads: UploadedFile[] = []
      for (const file of attachments) {
        const artifact = await api.uploadArtifact(runId, file, attemptId || undefined)
        uploads.push({ name: file.name, artifactId: artifact.id })
      }
      const { manifest, unmatched } =
        format === 'junit' ? { manifest: [], unmatched: [] } : buildManifest(parsed, uploads)
      const outcome = await api.importReport(runId, {
        format,
        attemptId: attemptId || undefined,
        report: parsed,
        manifest,
      })
      setNotice(
        `${outcome.replay ? 'Already imported: ' : 'Imported '}${outcome.receipt.accepted} result(s).` +
          (unmatched.length
            ? ` ${unmatched.length} attachment path(s) in the report had no matching upload and are recorded as missing.`
            : ''),
      )
      setReport(null)
      setAttachments([])
      await load()
      onImported()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Import failed.')
      await load()
    } finally {
      setBusy(false)
    }
  }

  const issue = async () => {
    setBusy(true)
    setError(null)
    try {
      const created = await api.issueCredential(runId, {
        label,
        reason,
        attemptId: attemptId || undefined,
        ttlMinutes: 60,
      })
      setIssued(created.token)
      setLabel('')
      setReason('')
      setCredentials((await api.credentials(runId)).credentials)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not issue the credential.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="imports-view">
      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="banner" role="status">
          {notice}
        </p>
      )}

      <h4>Import test results</h4>
      {allowed ? (
        <form
          className="import-form"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
          aria-label="Import test results"
        >
          <label>
            Format
            <select value={format} onChange={(event) => setFormat(event.target.value as Format)}>
              <option value="playwright">Playwright JSON report</option>
              <option value="junit">JUnit XML</option>
              <option value="generic">Generic JSON (schema 1)</option>
            </select>
          </label>
          <label>
            Attempt
            <select value={attemptId} onChange={(event) => setAttemptId(event.target.value)}>
              <option value="">Not tied to an attempt</option>
              {attempts.map((attempt) => (
                <option key={attempt.id} value={attempt.id}>
                  {attempt.label}
                  {attempt.current ? ' — current' : ' — superseded'}
                </option>
              ))}
            </select>
          </label>
          <label>
            Report file
            <input
              type="file"
              accept={format === 'junit' ? '.xml,text/xml' : '.json,application/json'}
              onChange={(event) => setReport(event.target.files?.[0] ?? null)}
            />
          </label>
          <label>
            Attachments (screenshots, traces, logs)
            <input
              type="file"
              multiple
              onChange={(event) => setAttachments([...(event.target.files ?? [])])}
            />
          </label>
          <button type="submit" className="primary" disabled={!report || busy}>
            {busy ? 'Importing…' : 'Import'}
          </button>
          <p className="hint">
            Imported results are supporting evidence. They never mark a run passed, clear a failure, or
            satisfy a review gate. Attachments are matched to the report by file name.
          </p>
        </form>
      ) : (
        <p className="hint">Importing test results needs the owner or admin role ({role} can read them).</p>
      )}

      <h4>Imports</h4>
      {receipts === null ? (
        <p className="hint">Loading…</p>
      ) : receipts.length === 0 ? (
        <p className="empty">Nothing has been imported yet.</p>
      ) : (
        <ul className="receipts">
          {receipts.map((receipt) => {
            const late = receipt.context.runEnded || receipt.context.reviewsAtReceipt.some((r) => r.human)
            return (
              <li key={receipt.id} className={receipt.outcome}>
                <span className={`badge ${receipt.outcome === 'accepted' ? 'ok' : 'bad'}`}>
                  {receipt.outcome}
                </span>{' '}
                {receipt.format} from {receipt.producer} at {new Date(receipt.receivedAt).toLocaleString()}
                {receipt.outcome === 'accepted' ? ` — ${receipt.accepted} result(s)` : ` — ${receipt.reason}`}
                {late && (
                  <span
                    className="badge warn"
                    title="The run had already finished or been reviewed when this arrived."
                  >
                    arrived late (run was {receipt.context.runStatus.replace(/_/g, ' ')})
                  </span>
                )}
                {receipt.warnings.map((warning) => (
                  <div key={warning} className="hint">
                    {warning}
                  </div>
                ))}
              </li>
            )
          })}
        </ul>
      )}

      {allowed && (
        <>
          <h4>CI credentials</h4>
          <p className="hint">
            A credential lets a pipeline submit evidence for this run (and attempt, if chosen) for an hour. It
            can do nothing else.
          </p>
          <form
            className="import-form"
            onSubmit={(event) => {
              event.preventDefault()
              void issue()
            }}
            aria-label="Issue a CI credential"
          >
            <label>
              Label
              <input
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder="ci-playwright"
              />
            </label>
            <label>
              Reason
              <input
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Why does CI need this?"
              />
            </label>
            <button type="submit" disabled={label.trim().length < 2 || reason.trim().length < 8 || busy}>
              Issue credential
            </button>
          </form>
          {issued && (
            <p className="banner warn" role="status">
              Copy this now; it is shown once: <code>{issued}</code>
            </p>
          )}
          <ul>
            {credentials.map((credential) => (
              <li key={credential.id}>
                {credential.label}
                {credential.attemptId ? ` (attempt ${credential.attemptId})` : ''} — expires{' '}
                {new Date(credential.expiresAt).toLocaleTimeString()}
                {credential.revokedAt ? (
                  ' — revoked'
                ) : (
                  <button
                    type="button"
                    className="link"
                    onClick={() =>
                      void api
                        .revokeCredential(runId, credential.id)
                        .then(() => api.credentials(runId))
                        .then((next) => setCredentials(next.credentials))
                    }
                  >
                    {' '}
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
