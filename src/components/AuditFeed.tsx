import type { Tower } from '../hooks/useTower'
import type { Principal } from '../types'
import { AccessPanel } from './AccessPanel'
import { EmergencyPanel } from './EmergencyPanel'
import { OrgPolicyPanel } from './OrgPolicyPanel'
import { WebhooksPanel } from './WebhooksPanel'

export function AuditFeed({ tower, me }: { tower: Tower; me: Principal }) {
  const { audit, auditTotal } = tower.state
  return (
    <aside className="audit">
      <AccessPanel me={me} />
      <OrgPolicyPanel me={me} tower={tower} />
      {me.role === 'admin' && <WebhooksPanel />}
      {me.role === 'admin' && <EmergencyPanel tower={tower} />}
      <h2>Audit</h2>
      <ul>
        {audit.slice(0, 60).map((entry) => (
          <li key={entry.id} className={entry.kind}>
            <span className="when">{new Date(entry.at).toLocaleTimeString()}</span>
            <strong>{entry.title}</strong>
            {entry.actor && <span className="actor"> · {entry.actor}</span>}
            <p>{entry.detail}</p>
            {entry.ruleId && <code>{entry.ruleId}</code>}
          </li>
        ))}
        {audit.length === 0 && <li className="empty">No events yet.</li>}
      </ul>
      {auditTotal !== undefined && auditTotal > 60 && (
        <p className="hint">Showing the latest 60 of {auditTotal} events.</p>
      )}
    </aside>
  )
}
