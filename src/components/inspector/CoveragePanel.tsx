import type { RunDetail } from '../../types'
import { CATEGORY_LABEL } from '../../lib/trace'

/** What was captured, and what the numbers cannot prove. Collection health is separate from the run's outcome. */
export function CoveragePanel({ detail }: { detail: RunDetail }) {
  const { coverage, storage } = detail
  if (!detail.inspector) {
    return (
      <section className="coverage" aria-label="Evidence coverage">
        <h3>Evidence coverage</h3>
        <p className="banner warn">
          This Tower stores state in a JSON file, so traces are not captured. Run the SQLite migration to
          enable the Run Inspector.
        </p>
      </section>
    )
  }
  const gaps = (coverage?.producers ?? []).flatMap((producer) =>
    producer.gaps.map((gap) => ({ ...gap, producer: producer.producerId })),
  )
  const lost = (coverage?.producers ?? []).flatMap((producer) =>
    producer.declaredLost.map((range) => ({ ...range, producer: producer.producerId })),
  )
  const incomplete = coverage?.incompleteCalls ?? []
  const clean = gaps.length === 0 && lost.length === 0 && incomplete.length === 0 && !coverage?.unresolved

  return (
    <section className="coverage" aria-label="Evidence coverage">
      <h3>Evidence coverage</h3>
      {storage.degraded && (
        <p className="banner error" role="alert">
          Storage is degraded: a recent write failed ({storage.lastError}). Evidence may be incomplete and new
          stages will not start until it recovers.
        </p>
      )}
      <p className={clean ? 'hint' : 'banner warn'}>
        {coverage?.total ?? 0} trace event(s) captured.{' '}
        {clean
          ? 'No gaps are known. This does not prove nothing happened before collection started or after the last event.'
          : 'Capture has known gaps; the run outcome above is not affected by them, but the record is incomplete.'}
      </p>
      <ul className="coverage-counts">
        {Object.entries(coverage?.byCategory ?? {}).map(([category, count]) => (
          <li key={category}>
            {CATEGORY_LABEL[category] ?? category}: <strong>{count}</strong>
          </li>
        ))}
      </ul>
      {incomplete.length > 0 && (
        <div>
          <strong>{incomplete.length} call(s) with no recorded completion</strong>
          <ul>
            {incomplete.map((call) => (
              <li key={call.callId}>
                <code>{call.tool ?? 'tool'}</code> {call.target && <code>{call.target}</code>} — incomplete,
                not known to have succeeded
              </li>
            ))}
          </ul>
        </div>
      )}
      {gaps.length > 0 && (
        <div>
          <strong>Missing events</strong>
          <ul>
            {gaps.map((gap) => (
              <li key={`${gap.producer}-${gap.from}`}>
                {gap.producer}: sequence {gap.from}
                {gap.to !== gap.from ? `–${gap.to}` : ''} never arrived
              </li>
            ))}
          </ul>
        </div>
      )}
      {lost.length > 0 && (
        <div>
          <strong>Events the producer reported lost</strong>
          <ul>
            {lost.map((range) => (
              <li key={`${range.producer}-${range.from}`}>
                {range.producer}: {range.from}
                {range.to !== range.from ? `–${range.to}` : ''} — {range.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      {coverage?.retention && (
        <p className="banner warn" role="status">
          {coverage.retention.deleted} trace event(s) were removed under the retention policy (events received
          before {new Date(coverage.retention.before).toLocaleString()}). What happened in that period is no
          longer visible here.
        </p>
      )}
      {(coverage?.unresolved ?? 0) > 0 && (
        <p className="hint">{coverage?.unresolved} event(s) could not be attributed to an attempt.</p>
      )}
      <details>
        <summary>What coverage cannot show</summary>
        <ul>
          {(coverage?.caveats ?? []).map((caveat) => (
            <li key={caveat}>{caveat}</li>
          ))}
        </ul>
      </details>
    </section>
  )
}
