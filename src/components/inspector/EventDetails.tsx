import type { TraceEvent } from '../../types'
import {
  CATEGORY_LABEL,
  STATUS_LABEL,
  clock,
  exitText,
  formatDuration,
  receiptDelaySeconds,
  shortHash,
  toneOf,
} from '../../lib/trace'

interface Props {
  event: TraceEvent
  related: TraceEvent[]
  incomplete: boolean
  onSelect: (eventId: string) => void
  onFilterSession: (sessionId: string) => void
}

const Unreported = () => <span className="unreported">not reported</span>

const exitSources: Record<string, string> = {
  runtime: 'Runtime-reported exit code',
  'tower-executor': 'Tower executor',
  unknown: 'Unknown',
}
const enforcers: Record<string, string> = {
  'runtime-sandbox': 'Runtime sandbox',
  'tower-executor': 'Tower executor and sandbox',
  unknown: 'Unknown',
}

/** Everything known about one event, with an explicit note wherever a field is unavailable. */
export function EventDetails({ event, related, incomplete, onSelect, onFilterSession }: Props) {
  const delay = receiptDelaySeconds(event)
  const exit = exitText(event)
  const isDecision = event.category === 'policy' || (event.category === 'delegation' && event.ruleId)
  const exitSource =
    typeof event.payload?.exitSource === 'string' ? exitSources[event.payload.exitSource] : null
  const enforcement =
    typeof event.payload?.enforcement === 'string' ? enforcers[event.payload.enforcement] : null
  return (
    <section className="event-details" aria-label="Event details">
      <header>
        <h3>{event.summary}</h3>
        <span className={`badge ${toneOf(event)}`}>
          {CATEGORY_LABEL[event.category]} · {STATUS_LABEL[event.status]}
        </span>
      </header>

      {incomplete && (
        <p className="banner warn" role="status">
          No completion was recorded for this call. It is incomplete, not known to have succeeded.
        </p>
      )}
      {exit && event.exitCode !== null && event.exitCode !== 0 && (
        <p className="banner error">
          The command exited non-zero. That is an execution failure; no structured test evidence has
          classified it as an assertion failure.
        </p>
      )}
      {exit && event.exitCode === null && (
        <p className="hint">
          The runtime did not report an exit code, so the outcome of this command is unknown.
        </p>
      )}

      <dl>
        <dt>Source</dt>
        <dd>
          {event.source === 'tower'
            ? exitSource || enforcement
              ? 'Observed by the Control Tower'
              : 'Control Tower lifecycle'
            : `Observed by ${event.source}`}{' '}
          · producer <code>{event.producerId}</code>
          {event.producerSeq !== null && <> #{event.producerSeq}</>}
        </dd>
        <dt>Happened</dt>
        <dd>{new Date(event.sourceTime).toLocaleString()} (as reported by the source)</dd>
        <dt>Received</dt>
        <dd>
          {clock(event.receivedAt)}
          {delay > 5 && <span className="badge warn"> delayed {formatDuration(delay)}</span>}
        </dd>
        <dt>Agent</dt>
        <dd>{event.agentId ?? <Unreported />}</dd>
        <dt>Tool</dt>
        <dd>{event.tool ? <code>{event.tool}</code> : <Unreported />}</dd>
        <dt>Target</dt>
        <dd>{event.target ? <code>{event.target}</code> : <Unreported />}</dd>
        {exit && (
          <>
            <dt>Exit</dt>
            <dd>{event.exitCode === null ? 'unknown' : event.exitCode}</dd>
            <dt>Exit source</dt>
            <dd>{exitSource ?? <Unreported />}</dd>
          </>
        )}
        {['tool', 'command', 'policy', 'delegation'].includes(event.category) && (
          <>
            <dt>Enforcement</dt>
            <dd>{enforcement ?? <Unreported />}</dd>
          </>
        )}
        <dt>Session</dt>
        <dd>
          {event.sessionId ? (
            <button type="button" className="link" onClick={() => onFilterSession(event.sessionId!)}>
              {event.sessionId}
            </button>
          ) : (
            <Unreported />
          )}
          {event.parentSessionId && <> · delegated from {event.parentSessionId}</>}
        </dd>
        <dt>Call</dt>
        <dd>{event.callId ? <code>{event.callId}</code> : <Unreported />}</dd>
        {isDecision && (
          <>
            <dt>Decision rule</dt>
            <dd>
              {event.ruleId ? <code>{event.ruleId}</code> : <Unreported />}
              {' · '}policy <code>{shortHash(event.policyHash) ?? 'hash not reported'}</code>
            </dd>
          </>
        )}
      </dl>

      {isDecision && (
        <p className="hint">
          This is the rule evaluation recorded when it happened, under the policy hash shown. It is not a
          re-evaluation against today’s settings.
        </p>
      )}
      {event.unresolved && (
        <p className="banner warn">
          This event came from a session no run has claimed (for example a manual session).
        </p>
      )}

      {event.payload && (
        <>
          <h4>Recorded detail</h4>
          <pre>{JSON.stringify(event.payload, null, 2)}</pre>
        </>
      )}
      <p className="hint">
        {event.redaction.applied
          ? `${event.redaction.markers} value(s) were redacted before storage (redaction policy v${event.redaction.policy}).`
          : 'No credentials were detected in this event.'}{' '}
        Inputs and outputs are summarised; hidden model reasoning is never captured.
      </p>

      {event.artifactIds.length > 0 && (
        <>
          <h4>Artifacts</h4>
          <ul>
            {event.artifactIds.map((id) => (
              <li key={id}>
                <code>{id}</code>
              </li>
            ))}
          </ul>
        </>
      )}

      <h4>Related events</h4>
      {related.length === 0 ? (
        <p className="hint">None among the events loaded.</p>
      ) : (
        <ul className="related">
          {related.map((other) => (
            <li key={other.eventId}>
              <button type="button" className="link" onClick={() => onSelect(other.eventId)}>
                {clock(other.sourceTime)} {other.summary}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
