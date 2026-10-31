import type { Lamp, NextStep, PageTab } from '../lib/readiness'

const TAB_LABEL: Record<PageTab, string> = {
  overview: 'Overview',
  agents: 'Agents',
  gates: 'Gates & budgets',
  skills: 'Skills & tools',
  runtime: 'Runtime',
  checks: 'Checks',
}

interface Props {
  lamps: Lamp[]
  next: NextStep
  current: PageTab
  onGo: (tab: PageTab) => void
}

/** Whether this repository is safe to run, at a glance, and the one thing to do about it. */
export function StatusStrip({ lamps, next, current, onGo }: Props) {
  return (
    <section className="status-strip" aria-label="Readiness">
      <ul className="lamps">
        {lamps.map((lamp) => (
          <li key={lamp.id} className={`lamp ${lamp.state}`}>
            <span className="dot" aria-hidden="true" />
            <span className="sr-only">
              {lamp.state === 'ok'
                ? 'Good: '
                : lamp.state === 'idle'
                  ? 'Pending: '
                  : lamp.state === 'attention'
                    ? 'Needs attention: '
                    : 'Blocked: '}
            </span>
            {lamp.label}
          </li>
        ))}
      </ul>
      <p className="next" role="status">
        {next.text}
        {next.tab && next.tab !== current && (
          <>
            {' '}
            <button type="button" className="link" onClick={() => onGo(next.tab!)}>
              Open {TAB_LABEL[next.tab]}
            </button>
          </>
        )}
      </p>
    </section>
  )
}
