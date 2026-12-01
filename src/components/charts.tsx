import type { Metrics } from '../types'

type Daily = NonNullable<Metrics['daily']>

/** "2 Mar", fixed to one spelling so labels match the rest of the (English) interface. */
const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })

/** A thin trend line for a stat tile; decorative, the number beside it is the information. */
export function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2 || Math.max(...values) === 0) return null
  const top = Math.max(...values)
  const points = values.map((value, i) => `${(i / (values.length - 1)) * 120},${30 - (value / top) * 26}`)
  return (
    <svg className="spark" viewBox="0 0 120 34" preserveAspectRatio="none" aria-hidden="true">
      <path d={`M0 34 L${points.join(' L')} L120 34 Z`} className="spark-fill" />
      <polyline points={points.join(' ')} className="spark-line" />
    </svg>
  )
}

/** "▲ 14%" against the window before; says nothing when there is nothing to compare with. */
export function Trend({
  now,
  before,
  better = 'up',
  unit = '%',
}: {
  now: number | null
  before: number | null | undefined
  better?: 'up' | 'down'
  unit?: '%' | ' pts'
}) {
  if (now === null || before === null || before === undefined) return null
  const delta = unit === '%' ? (before === 0 ? null : ((now - before) / before) * 100) : now - before
  if (delta === null || Math.abs(delta) < 0.5)
    return <small className="trend flat">no change vs before</small>
  const up = delta > 0
  const good = (better === 'up') === up
  return (
    <small className={`trend ${good ? 'good' : 'bad'}`}>
      <span aria-hidden="true">{up ? '▲' : '▼'}</span> {Math.abs(Math.round(delta))}
      {unit} {up ? 'more' : 'less'} <span className="sr-only">than the window before</span>
      <span aria-hidden="true">vs before</span>
    </small>
  )
}

/** Runs per day with how many passed and failed; each day has a native tooltip and the whole chart a text summary. */
export function RunsChart({ daily }: { daily: Daily }) {
  const total = daily.reduce((sum, day) => sum + day.runs, 0)
  if (daily.length < 2 || total === 0) return <p className="hint">No runs in this window yet.</p>
  const peak = daily.reduce((best, day) => (day.runs > best.runs ? day : best))
  const top = Math.max(...daily.map((day) => day.runs), 1)
  const x = (i: number) => 20 + (i / (daily.length - 1)) * 560
  const y = (value: number) => 150 - (value / top) * 130
  const line = (pick: (day: Daily[number]) => number) =>
    daily.map((day, i) => `${x(i).toFixed(1)},${y(pick(day)).toFixed(1)}`).join(' ')
  return (
    <div className="chart">
      <svg
        viewBox="0 0 600 190"
        role="img"
        aria-label={`Runs per day over ${daily.length} days: ${total} in total, busiest on ${shortDate(peak.date)} with ${peak.runs}.`}
      >
        {[0, 0.5, 1].map((fraction) => (
          <g key={fraction}>
            <line x1="20" x2="580" y1={y(top * fraction)} y2={y(top * fraction)} className="grid" />
            <text x="0" y={y(top * fraction) + 4} className="axis">
              {Math.round(top * fraction)}
            </text>
          </g>
        ))}
        <path
          d={`M${x(0)},150 L${line((day) => day.runs)
            .split(' ')
            .join(' L')} L${x(daily.length - 1)},150 Z`}
          className="area"
        />
        <polyline points={line((day) => day.runs)} className="series runs" />
        <polyline points={line((day) => day.passed)} className="series passed" />
        <polyline points={line((day) => day.failed)} className="series failed" />
        {daily.map((day, i) => (
          <circle key={day.date} cx={x(i)} cy={y(day.runs)} r="7" className="hit">
            <title>{`${shortDate(day.date)}: ${day.runs} run${day.runs === 1 ? '' : 's'}, ${day.passed} passed, ${day.failed} failed`}</title>
          </circle>
        ))}
        <text x="20" y="176" className="axis">
          {shortDate(daily[0].date)}
        </text>
        <text x="300" y="176" textAnchor="middle" className="axis">
          {shortDate(daily[Math.floor(daily.length / 2)].date)}
        </text>
        <text x="580" y="176" textAnchor="end" className="axis">
          {shortDate(daily.at(-1)!.date)}
        </text>
      </svg>
      <ul className="legend" aria-hidden="true">
        <li>
          <i className="runs" /> All runs
        </li>
        <li>
          <i className="passed" /> Passed
        </li>
        <li>
          <i className="failed" /> Failed
        </li>
      </ul>
    </div>
  )
}

export interface Slice {
  label: string
  value: number
  tone: 'ok' | 'warn' | 'bad' | 'idle'
}

/** Outcomes as a ring with the numbers beside it, so colour is never the only carrier. */
export function Donut({ slices }: { slices: Slice[] }) {
  const total = slices.reduce((sum, slice) => sum + slice.value, 0)
  if (total === 0) return <p className="hint">No runs in this window yet.</p>
  const r = 48
  const circumference = 2 * Math.PI * r
  let offset = 0
  return (
    <div className="donut">
      <svg viewBox="0 0 130 130" width="130" height="130" role="img" aria-label={`${total} runs by outcome`}>
        <circle cx="65" cy="65" r={r} className="ring-bg" />
        {slices
          .filter((slice) => slice.value > 0)
          .map((slice) => {
            const length = (slice.value / total) * circumference
            const node = (
              <circle
                key={slice.label}
                cx="65"
                cy="65"
                r={r}
                className={`slice ${slice.tone}`}
                strokeDasharray={`${length} ${circumference - length}`}
                strokeDashoffset={-offset}
              />
            )
            offset += length
            return node
          })}
        <text x="65" y="63" textAnchor="middle" className="donut-total">
          {total}
        </text>
        <text x="65" y="80" textAnchor="middle" className="axis">
          runs
        </text>
      </svg>
      <ul className="leg">
        {slices.map((slice) => (
          <li key={slice.label}>
            <i className={slice.tone} aria-hidden="true" />
            {slice.label}
            <b>{slice.value}</b>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Run statuses folded into the four outcomes a person cares about. */
export function outcomeSlices(byStatus: Record<string, number>): Slice[] {
  const n = (...keys: string[]) => keys.reduce((sum, key) => sum + (byStatus[key] ?? 0), 0)
  const known = n(
    'passed',
    'awaiting_review',
    'paused',
    'recovery_required',
    'failed',
    'denied',
    'pending',
    'running',
    'pause_requested',
    'cancelling',
  )
  const all = Object.values(byStatus).reduce((sum, value) => sum + value, 0)
  return [
    { label: 'Passed', value: n('passed'), tone: 'ok' },
    { label: 'Needs a person', value: n('awaiting_review', 'paused', 'recovery_required'), tone: 'warn' },
    { label: 'Failed or denied', value: n('failed', 'denied'), tone: 'bad' },
    { label: 'In progress', value: n('pending', 'running', 'pause_requested', 'cancelling'), tone: 'idle' },
    ...(all - known > 0 ? [{ label: 'Cancelled or other', value: all - known, tone: 'idle' as const }] : []),
  ]
}
