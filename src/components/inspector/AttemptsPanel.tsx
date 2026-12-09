import { useEffect, useState } from 'react'
import { api } from '../../api'
import type { RunAttemptsResponse, StageRun } from '../../types'
import { STAGE_LABEL } from '../../lib/trace'

function StageBody({ stage }: { stage: StageRun }) {
  return (
    <div className="attempt-body">
      {stage.error && <p className="error">{stage.error}</p>}
      {stage.startedAt && (
        <p>
          Stage model: <code>{stage.observedModel ?? 'not reported'}</code>
          {stage.requestedModel && (
            <>
              {' '}
              · requested <code>{stage.requestedModel}</code>
            </>
          )}
          {stage.observedModel && stage.requestedModel && stage.observedModel !== stage.requestedModel && (
            <strong> · differs from requested</strong>
          )}
        </p>
      )}
      {stage.commands.length > 0 && (
        <ul className="attempt-commands">
          {stage.commands.map((command, index) => (
            <li key={index} className={command.exit === 0 ? 'ok' : 'bad'}>
              <code>{command.command}</code> <span className="exit">exit {command.exit ?? 'unknown'}</span>
            </li>
          ))}
        </ul>
      )}
      {stage.denials.length > 0 && <p>{stage.denials.length} policy denial(s)</p>}
      {(stage.autoReviews ?? []).map((review) => (
        <p key={review.round}>
          Independent review round {review.round}: <strong>{review.verdict}</strong> ({review.findings.length}{' '}
          finding(s))
          {!review.skipped && (
            <>
              {' '}
              · model <code>{review.observedModels?.join(', ') || 'not reported'}</code>
              {review.model && (
                <>
                  {' '}
                  · requested <code>{review.model}</code>
                </>
              )}
              {review.model && review.observedModels?.some((model) => model !== review.model) && (
                <strong> · differs from requested</strong>
              )}
            </>
          )}
        </p>
      ))}
      {stage.review && (
        <p>
          Human review: <strong>{stage.review.decision}</strong>
          {stage.review.note ? ` — ${stage.review.note}` : ''}
        </p>
      )}
      {stage.output && (
        <details>
          <summary>Output</summary>
          <pre>{stage.output}</pre>
        </details>
      )}
      {stage.diff && (
        <details>
          <summary>Diff</summary>
          <pre className="diff">{stage.diff}</pre>
        </details>
      )}
    </div>
  )
}

/** Every stage attempt, including the ones a repair or review revision replaced. */
export function AttemptsPanel({ runId, refreshKey }: { runId: string; refreshKey: string }) {
  const [data, setData] = useState<RunAttemptsResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .runAttempts(runId)
      .then((next) => {
        setData(next)
        setError(null)
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : 'Could not load attempts.'))
  }, [runId, refreshKey])

  if (error) return <p className="banner error">{error}</p>
  if (!data) return <p className="hint">Loading attempts…</p>
  return (
    <ol className="attempts">
      {data.attempts.map((attempt) => (
        <li key={attempt.id} className="attempt superseded">
          <details>
            <summary>
              {STAGE_LABEL[attempt.stage.stage]} attempt {attempt.ordinal}{' '}
              <span className="badge neutral">{attempt.cause.replace(/_/g, ' ')}</span>{' '}
              <span className="badge warn">replaced by {attempt.supersededBy.replace(/_/g, ' ')}</span>{' '}
              <span className="meta">{attempt.id}</span>
            </summary>
            <StageBody stage={attempt.stage} />
          </details>
        </li>
      ))}
      {data.current.map((stage) => (
        <li key={stage.stage} className="attempt current">
          <details open={stage.status === 'failed' || stage.status === 'awaiting_review'}>
            <summary>
              {STAGE_LABEL[stage.stage]} — current{' '}
              <span className={`badge ${stage.status}`}>{stage.status.replace(/_/g, ' ')}</span>{' '}
              <span className="meta">
                {stage.attemptId ?? 'no attempt id (recorded before attempts existed)'}
              </span>
            </summary>
            <StageBody stage={stage} />
          </details>
        </li>
      ))}
      {data.attempts.length === 0 && (
        <li className="hint">
          No stage has been superseded: every stage below is its first and only attempt.
        </li>
      )}
    </ol>
  )
}
