import { useEffect, useState } from 'react'
import { api } from '../../api'
import type { RunLedger } from '../../types'

const percent = (value: number | null) => (value === null ? 'unknown' : `${Math.round(value * 100)}%`)

/** Where this run's effort went: the stages chosen, every attempt and review round, and tokens as reported. */
export function LedgerPanel({ runId, refreshKey }: { runId: string; refreshKey?: number | string }) {
  const [ledger, setLedger] = useState<RunLedger | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setError(null)
    api
      .runLedger(runId)
      .then(setLedger)
      .catch((caught) => setError(caught instanceof Error ? caught.message : 'Could not load the ledger.'))
  }, [runId, refreshKey])

  if (error) return <p className="banner error">{error}</p>
  if (!ledger) return <p className="hint">Loading ledger…</p>
  const { usage, scope } = ledger

  return (
    <div className="ledger" data-testid="ledger">
      {scope ? (
        <p>
          <strong>Stages run:</strong> {scope.stages.join(' → ')}
          {scope.skipped.length > 0 && <> · not needed: {scope.skipped.join(', ')}</>} ({scope.source}:{' '}
          {scope.reason})
        </p>
      ) : (
        <p className="hint">This run predates stage selection; it ran every enabled stage.</p>
      )}
      {usage.reported ? (
        <dl className="tiles">
          <div>
            <dt>Tokens</dt>
            <dd>{usage.totalTokens.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Work</dt>
            <dd>{usage.workTokens.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Rework</dt>
            <dd>{usage.reworkTokens.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Review</dt>
            <dd>{usage.reviewTokens.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Rework share</dt>
            <dd>{percent(usage.reworkShare)}</dd>
          </div>
        </dl>
      ) : (
        <p className="banner warn" role="status">
          The runtime reported no token use for this run, so spend is unknown (not zero).
        </p>
      )}
      <p className="hint">
        Context sent, estimated: {usage.contextEstimatedTokens.toLocaleString()} tokens (characters ÷ 4).
        {usage.total.cost > 0 && ` Reported cost: ${usage.total.cost.toFixed(4)}.`}
      </p>
      <table className="repo-table">
        <thead>
          <tr>
            <th>When</th>
            <th>What</th>
            <th>Detail</th>
            <th>Tokens</th>
          </tr>
        </thead>
        <tbody>
          {ledger.entries.map((entry, index) => (
            <tr key={`${entry.at}-${index}`} className={`ledger-${entry.kind}`}>
              <td>{new Date(entry.at).toLocaleTimeString()}</td>
              <td>{entry.title}</td>
              <td>{entry.detail}</td>
              <td>{entry.tokens === null ? '–' : entry.tokens.toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button
        type="button"
        onClick={() => {
          const blob = new Blob([JSON.stringify(ledger, null, 2)], { type: 'application/json' })
          const link = document.createElement('a')
          link.href = URL.createObjectURL(blob)
          link.download = `${runId}-ledger.json`
          link.click()
          URL.revokeObjectURL(link.href)
        }}
      >
        Download ledger (.json)
      </button>
    </div>
  )
}
