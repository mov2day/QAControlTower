import { useEffect, useRef, useState } from 'react'
import { api } from '../../api'
import { formatBytes } from '../../lib/manifest'
import type { ArtifactView } from '../../types'

function Preview({ artifact }: { artifact: ArtifactView }) {
  const [url, setUrl] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const created = useRef<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .artifactBlob(artifact.id)
      .then(async (blob) => {
        if (cancelled) return
        if (artifact.mime.startsWith('image/') || artifact.mime.startsWith('video/')) {
          created.current = URL.createObjectURL(blob)
          setUrl(created.current)
        } else if (
          artifact.mime === 'text/plain' ||
          artifact.mime === 'text/markdown' ||
          artifact.mime === 'application/json'
        ) {
          // Rendered as text in a <pre>, never as markup.
          setText((await blob.text()).slice(0, 20_000))
        }
      })
      .catch(
        (caught) =>
          !cancelled && setError(caught instanceof Error ? caught.message : 'Could not load this artifact.'),
      )
    return () => {
      cancelled = true
      if (created.current) URL.revokeObjectURL(created.current)
    }
  }, [artifact.id, artifact.mime])

  if (error) return <p className="banner error">{error}</p>
  if (url && artifact.mime.startsWith('image/'))
    return <img src={url} alt={artifact.name} className="artifact-image" />
  if (url) return <video src={url} controls className="artifact-image" />
  if (text !== null) return <pre className="artifact-text">{text}</pre>
  return <p className="hint">Loading…</p>
}

const previewable = (artifact: ArtifactView) =>
  artifact.availability === 'available' &&
  artifact.integrity === 'intact' &&
  (artifact.mime.startsWith('image/') ||
    artifact.mime.startsWith('video/') ||
    ['text/plain', 'text/markdown', 'application/json'].includes(artifact.mime))

export function ArtifactsView({
  runId,
  refreshKey,
  focus,
}: {
  runId: string
  refreshKey: string
  focus: string | null
}) {
  const [artifacts, setArtifacts] = useState<ArtifactView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(focus)

  useEffect(() => setOpen(focus), [focus])
  useEffect(() => {
    api
      .runArtifacts(runId)
      .then((next) => {
        setArtifacts(next.artifacts)
        setError(null)
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : 'Could not load artifacts.'))
  }, [runId, refreshKey])

  if (error) return <p className="banner error">{error}</p>
  if (!artifacts) return <p className="hint">Loading artifacts…</p>
  if (artifacts.length === 0) return <p className="empty">No artifacts are attached to this run.</p>

  return (
    <div className="artifacts-view">
      <p className="hint">
        Screenshots, videos and logs can contain sensitive information. The Tower redacts known credentials
        from text but cannot redact pictures or video. A checksum shows the bytes are unchanged since they
        were stored; it does not show the content is true.
      </p>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Type</th>
            <th>Size</th>
            <th>SHA-256 (stored)</th>
            <th>State</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {artifacts.map((artifact) => (
            <tr key={artifact.id}>
              <td>
                {artifact.name}
                <div className="meta">
                  {artifact.origin} · {artifact.createdBy}
                  {artifact.redaction.applied && ` · ${artifact.redaction.markers} value(s) redacted`}
                </div>
              </td>
              <td>{artifact.mime}</td>
              <td>{formatBytes(artifact.size)}</td>
              <td>
                <code title={artifact.sha256}>{artifact.sha256.slice(0, 12)}</code>
                {artifact.originalSha256 && artifact.originalSha256 !== artifact.sha256 && (
                  <div className="meta">
                    sent as <code>{artifact.originalSha256.slice(0, 12)}</code>
                  </div>
                )}
              </td>
              <td>
                {artifact.availability !== 'available' ? (
                  <span className="badge warn">{artifact.availability}</span>
                ) : artifact.integrity === 'intact' ? (
                  <span className="badge ok">intact</span>
                ) : (
                  <span className="badge bad">changed on disk</span>
                )}
              </td>
              <td className="row">
                {previewable(artifact) && (
                  <button type="button" onClick={() => setOpen(open === artifact.id ? null : artifact.id)}>
                    {open === artifact.id ? 'Hide' : 'View'}
                  </button>
                )}
                {artifact.availability === 'available' && artifact.integrity === 'intact' && (
                  <button type="button" onClick={() => void api.downloadArtifact(artifact.id, artifact.name)}>
                    Download
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {open && artifacts.find((a) => a.id === open) && (
        <Preview artifact={artifacts.find((a) => a.id === open)!} />
      )}
    </div>
  )
}
