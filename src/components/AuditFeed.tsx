import { useState } from 'react'
import { Link } from 'react-router'
import type { Tower } from '../hooks/useTower'
import type { Principal } from '../types'
import { AccessPanel } from './AccessPanel'
import { AuditIntegrity } from './AuditIntegrity'
import { EmergencyPanel } from './EmergencyPanel'
import { OrgPolicyPanel } from './OrgPolicyPanel'
import { WebhooksPanel } from './WebhooksPanel'

const KIND_LABEL: Record<string, string> = {
  deny: 'Blocked',
  alert: 'Alert',
  revocation: 'Revoked',
  review: 'Needs a person',
  approval: 'Approved',
  deploy: 'Published',
  error: 'Error',
  budget: 'Budget',
}

export function AuditFeed({ tower, me }: { tower: Tower; me: Principal }) {
  const { audit, auditTotal } = tower.state
  const [onlyImportant, setOnlyImportant] = useState(false)
  const shown = audit.filter(
    (entry) => !onlyImportant || ['deny', 'alert', 'revocation', 'review', 'error'].includes(entry.kind),
  )

  return (
    <aside className="audit">
      <details className="admin">
        <summary>Admin tools</summary>
        <OrgPolicyPanel me={me} tower={tower} />
        <AccessPanel me={me} />
        {me.role === 'admin' && <WebhooksPanel />}
        {me.role === 'admin' && <EmergencyPanel tower={tower} />}
      </details>

      <header className="audit-head">
        <h2>Activity</h2>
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
