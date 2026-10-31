import { useEffect, useState } from 'react'
import { api } from '../../api'
import { RUNTIME_NAMES } from '../../lib/runtimes'
import type { Binding, TraceEvent, VerificationReport } from '../../types'
import { EffectivePermissions } from '../EffectivePermissions'

const ORIGIN: Record<string, string> = {
  project: 'project',
  user: 'your settings',
  sessionFlags: 'flags',
  mdm: 'managed',
  system: 'managed',
}

interface Observation {
  agent?: string | null
  flags?: Array<{ id: string; detail: string }>
  settings?: Array<{ scope: string; disableAllHooks?: boolean }>
}

/**
 * What the runtime resolved when the Tower published, labelled with the invocation it describes, and the
 * sessions people started since: observed when the runtime reports its configuration, otherwise not inspectable.
 */
export function EffectiveConfiguration({
  binding,
  report,
}: {
  binding: Binding
  report: VerificationReport
}) {
  const runtime = RUNTIME_NAMES[report.launch?.runtime ?? binding.runtime ?? 'opencode']
  const launch = report.launch
  return (
    <>
      <section className="panel effective-configuration" aria-labelledby="effective-heading">
        <h3 id="effective-heading">Effective configuration</h3>
        <p className="hint">
          {report.mode === 'static'
            ? `${runtime} cannot print what it resolved, so this is the Tower's check of the files it wrote, not ${runtime}'s answer.`
            : `A snapshot of what ${runtime} resolved for one invocation at publish. A later session may start with other flags, settings or trust.`}
        </p>
        <dl className="launch-context">
          <dt>Taken</dt>
          <dd>{new Date(report.checkedAt).toLocaleString()}</dd>
          {launch && (
            <>
              <dt>Runtime</dt>
              <dd>
                {runtime} {launch.version ?? '(version unknown)'} on {launch.platform}/{launch.arch}
              </dd>
              <dt>Launch</dt>
              <dd>{launch.launchPath === 'tower' ? 'Tower-driven' : 'as a person would start it'}</dd>
              {launch.trust !== 'not-applicable' && (
                <>
                  <dt>Trust</dt>
                  <dd>{launch.trust}</dd>
                </>
              )}
            </>
          )}
        </dl>
        {report.keys && report.keys.length > 0 && (
          <table>
            <thead>
              <tr>
                <th scope="col">Key</th>
                <th scope="col">Value</th>
                <th scope="col">From</th>
              </tr>
            </thead>
            <tbody>
              {report.keys.map((key) => (
                <tr key={key.key} className={key.status === 'from-project' ? undefined : 'deny'}>
                  <td>
                    <code>{key.key}</code>
                  </td>
                  <td>{key.value === null ? <em>not set</em> : <code>{key.value}</code>}</td>
                  <td>
                    {key.origin ? (ORIGIN[key.origin] ?? key.origin) : 'none'}
                    {key.status === 'overridden' && ' (overrides the Tower)'}
                    {key.status === 'not-loaded' && ' (project not loaded)'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {report.agents.some((agent) => agent.rules.length > 0) || report.problems.length > 0 ? (
        <EffectivePermissions report={report} />
      ) : null}
      <ObservedSessions binding={binding} />
    </>
  )
}

function ObservedSessions({ binding }: { binding: Binding }) {
  const [sessions, setSessions] = useState<TraceEvent[] | null>(null)
  useEffect(() => {
    let live = true
    api
      .unresolvedEvents(binding.id)
      .then(
        (result) =>
          live &&
          setSessions(
            result.events.filter(
              (event) => event.category === 'session' && event.status === 'started' && !event.parentSessionId,
            ),
          ),
      )
      .catch(() => live && setSessions([]))
    return () => {
      live = false
    }
  }, [binding.id])

  return (
    <section className="panel" aria-labelledby="sessions-heading">
      <h3 id="sessions-heading">Sessions people started</h3>
      {sessions === null ? (
        <p className="hint">Loading…</p>
      ) : sessions.length === 0 ? (
        <p className="empty">
          No sessions reported yet. They appear here when someone works in the repository.
        </p>
      ) : (
        <ul className="sessions">
          {sessions.slice(0, 20).map((event) => {
            const observation =
              event.payload?.kind === 'observation' ? (event.payload as unknown as Observation) : null
            return (
              <li key={event.eventId}>
                <span className="when">{new Date(event.sourceTime).toLocaleString()}</span>{' '}
                {observation ? (
                  <>
                    <span className="badge ok">observed</span> started as{' '}
                    <code>{observation.agent ?? 'no agent'}</code>
                    {(observation.flags ?? []).map((flag) => (
                      <p key={flag.id} className="flag">
                        <span className="badge warn">{flag.id.toLowerCase().replace(/-/g, ' ')}</span>{' '}
                        {flag.detail}
                      </p>
                    ))}
                  </>
                ) : (
                  <>
                    <span className="badge">not inspectable</span> the runtime does not report a session’s
                    configuration
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
