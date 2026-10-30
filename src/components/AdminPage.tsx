import type { Tower } from '../hooks/useTower'
import type { Principal } from '../types'
import { AccessPanel } from './AccessPanel'
import { EmergencyPanel } from './EmergencyPanel'
import { OrgPolicyPanel } from './OrgPolicyPanel'
import { RolloutPanel } from './RolloutPanel'
import { WebhooksPanel } from './WebhooksPanel'

/** Organisation-wide settings: the policy over every repository, its rollout, access and the emergency stop. */
export function AdminPage({ me, tower }: { me: Principal; tower: Tower }) {
  return (
    <div className="admin page">
      <header className="page-head">
        <h2>Admin</h2>
        <p className="meta">Settings that apply to every governed repository.</p>
      </header>
      <section className="panel">
        <OrgPolicyPanel me={me} tower={tower} />
      </section>
      <RolloutPanel role={me.role} refreshKey={tower.state.settings.orgPolicyHash ?? ''} />
      <section className="panel">
        <AccessPanel me={me} />
        {me.role !== 'admin' && <p className="hint">People and tokens are managed by an admin.</p>}
      </section>
      {me.role === 'admin' && (
        <section className="panel">
          <WebhooksPanel />
        </section>
      )}
      {me.role === 'admin' && (
        <section className="panel">
          <EmergencyPanel tower={tower} />
        </section>
      )}
    </div>
  )
}
