import type { ReadinessCheck } from '../../types'

const SPOKEN: Record<ReadinessCheck['state'], string> = {
  ok: 'Ready: ',
  attention: 'Needs attention: ',
  blocked: 'Blocked: ',
  unknown: 'Unknown: ',
}

const PATH_LABEL = { tower: 'Tower-driven runs', manual: 'Sessions you start' } as const

/** A runtime's readiness lamps; each one that is not ready says what to do, with the command when there is one. */
export function ReadinessChecks({
  checks,
  checking = false,
  onCheckAgain,
  compact = false,
}: {
  checks: ReadinessCheck[]
  checking?: boolean
  onCheckAgain?: () => void
  compact?: boolean
}) {
  if (checks.length === 0) return null
  return (
    <div className={compact ? 'readiness-checks compact' : 'readiness-checks'}>
      <ul className="lamps">
        {checks.map((check) => (
          <li key={check.id} className={`lamp ${check.state === 'unknown' ? 'idle' : check.state}`}>
            <span className="dot" aria-hidden="true" />
            <span className="sr-only">{SPOKEN[check.state]}</span>
            {check.label}
            {check.path && <span className="lamp-path">{PATH_LABEL[check.path]}</span>}
          </li>
        ))}
      </ul>
      {!compact &&
        checks
          .filter((check) => check.state !== 'ok')
          .map((check) => (
            <p key={check.id} className="readiness-next">
              {check.detail}
              {check.command && (
                <>
                  {' '}
                  <code className="command">{check.command}</code>
                </>
              )}
            </p>
          ))}
      {onCheckAgain && (
        <button
          type="button"
          className="quiet"
          onClick={onCheckAgain}
          disabled={checking}
          aria-busy={checking}
        >
          {checking ? 'Checking…' : 'Check again'}
        </button>
      )}
    </div>
  )
}
