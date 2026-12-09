import { useParams } from 'react-router'
import type { Tower } from '../hooks/useTower'
import type { Principal } from '../types'
import { AccessPanel } from './AccessPanel'
import { EmergencyPanel } from './EmergencyPanel'
import { OrgPolicyPanel } from './OrgPolicyPanel'
import { RolloutPanel } from './RolloutPanel'
import { WebhooksPanel } from './WebhooksPanel'
import { SectionNav } from './ui/SectionNav'

const SECTIONS = [
  {
    id: 'policy',
    label: 'Organisation policy',
    about: 'Denials no repository can configure its way past',
    adminOnly: false,
  },
  {
    id: 'access',
    label: 'People and tokens',
    about: 'Who can sign in, and what each role may do',
    adminOnly: false,
  },
  { id: 'webhooks', label: 'Notifications', about: 'Where the Tower sends events', adminOnly: true },
  {
    id: 'emergency',
    label: 'Emergency stop',
    about: 'Refuse every tool to every governed agent',
    adminOnly: true,
  },
] as const

/** Organisation-wide settings: the policy over every repository, its rollout, access and the emergency stop. */
export function AdminPage({ me, tower }: { me: Principal; tower: Tower }) {
  const { section } = useParams()
  const sections = SECTIONS.filter((entry) => !entry.adminOnly || me.role === 'admin')
  const current = sections.find((entry) => entry.id === section) ?? sections[0]
  return (
    <div className="admin">
      <header className="page-head">
        <h2>Admin</h2>
        <p className="meta">Settings that apply to every governed repository.</p>
      </header>
      <div className="policy-layout">
        <SectionNav
          label="Admin sections"
          current={current.id}
          items={sections.map((entry) => ({
            id: entry.id,
            label: entry.label,
            to: entry.id === sections[0].id ? '/admin' : `/admin/${entry.id}`,
          }))}
        />
        <div className="policy-body">
          <header className="section-head">
            <h3>{current.label}</h3>
            <p>{current.about}</p>
          </header>
          <div className="stack">
            {current.id === 'policy' && (
              <>
                <section className="panel">
                  <OrgPolicyPanel me={me} tower={tower} />
                </section>
                <RolloutPanel role={me.role} refreshKey={tower.state.settings.orgPolicyHash ?? ''} />
              </>
            )}
            {current.id === 'access' && (
              <section className="panel">
                <AccessPanel me={me} />
                {me.role !== 'admin' && <p className="hint">People and tokens are managed by an admin.</p>}
              </section>
            )}
            {current.id === 'webhooks' && (
              <section className="panel">
                <WebhooksPanel />
              </section>
            )}
            {current.id === 'emergency' && (
              <section className="panel">
                <EmergencyPanel tower={tower} />
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
