import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { Tower } from '../hooks/useTower'
import { AuditIntegrity } from './AuditIntegrity'

const KIND_LABEL: Record<string, string> = {
  deny: 'Blocked',
  alert: 'Alert',
  revocation: 'Revoked',
  review: 'Needs a person',
  approval: 'Approved',
  deploy: 'Published',
  error: 'Error',
  budget: 'Budget',
  'runtime-version': 'Runtime version',
  'trust-change': 'Trust changed',
  'model-mismatch': 'Model differs',
}

/** The latest audit events, in a drawer the person opens beside whatever they are working on. */
export function AuditFeed({
  tower,
  onClose,
  focusOnOpen = false,
}: {
  tower: Tower
  onClose: () => void
  /** Move focus into the drawer; true when the person just opened it, not when it was left open. */
  focusOnOpen?: boolean
}) {
  const { audit, auditTotal } = tower.state
  const [onlyImportant, setOnlyImportant] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (focusOnOpen) heading.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, focusOnOpen])
  const shown = audit.filter(
    (entry) =>
      !onlyImportant ||
      [
        'deny',
        'alert',
        'revocation',
        'review',
        'error',
        'runtime-version',
        'trust-change',
        'model-mismatch',
      ].includes(entry.kind),
  )

  return (
    <aside className="audit drawer" id="activity" aria-labelledby="activity-heading">
      <header className="audit-head">
        <h2 id="activity-heading" ref={heading} tabIndex={-1}>
          Activity
        </h2>
        <button type="button" className="quiet" aria-label="Close activity" onClick={onClose}>
          Close
        </button>
        <label className="inline">
          <input
            type="checkbox"
            checked={onlyImportant}
            onChange={(event) => setOnlyImportant(event.target.checked)}
          />
          Only what needs attention
        </label>
      </header>
      <AuditIntegrity refreshKey={auditTotal ?? audit.length} />
      <ul>
        {shown.slice(0, 60).map((entry) => (
          <li key={entry.id} className={entry.kind}>
            <span className="when">
              {new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
            <strong>{entry.title}</strong>
            {KIND_LABEL[entry.kind] && <span className={`kind ${entry.kind}`}>{KIND_LABEL[entry.kind]}</span>}
            {entry.actor && <span className="actor"> by {entry.actor}</span>}
            {entry.detail && <p>{entry.detail}</p>}
            {entry.ruleId && <code>{entry.ruleId}</code>}
          </li>
        ))}
        {shown.length === 0 && (
          <li className="empty">
            {onlyImportant
              ? 'Nothing needs attention.'
              : 'Nothing has happened yet. Publishing, runs and reviews show up here.'}
          </li>
        )}
      </ul>
      {auditTotal !== undefined && auditTotal > 60 && (
        <p className="hint">Showing the latest 60 of {auditTotal} events.</p>
      )}
      <p className="hint">
        <Link to="/audit">Search the full audit log</Link>
      </p>
    </aside>
  )
}
