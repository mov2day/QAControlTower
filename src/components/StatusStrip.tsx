import { Link } from 'react-router'
import { POLICY_SECTIONS, type Lamp, type NextStep, type PolicySection } from '../lib/readiness'

interface Props {
  lamps: Lamp[]
  next: NextStep
  /** Where a policy section lives, so the next step can link to it. */
  toSection: (section: PolicySection) => string
}

const PREFIX: Record<Lamp['state'], string> = {
  ok: 'Good: ',
  idle: 'Pending: ',
  attention: 'Needs attention: ',
  blocked: 'Blocked: ',
}

/** Whether this repository is safe to run, at a glance, and the one thing to do about it. */
export function StatusStrip({ lamps, next, toSection }: Props) {
  const target = POLICY_SECTIONS.find((entry) => entry.id === next.section)
  return (
    <section className="status-strip" aria-label="Readiness">
      <p className="next" role="status">
        {next.text}
        {target && (
          <>
            {' '}
            <Link to={toSection(target.id)}>Open {target.label}</Link>
          </>
        )}
      </p>
      <ul className="lamps">
        {lamps.map((lamp) => (
          <li key={lamp.id} className={`lamp ${lamp.state}`}>
            <span className="dot" aria-hidden="true" />
            <span className="sr-only">{PREFIX[lamp.state]}</span>
            {lamp.label}
          </li>
        ))}
      </ul>
    </section>
  )
}
