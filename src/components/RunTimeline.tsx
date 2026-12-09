import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { api } from '../api'
import { isActiveRun, type Run, type Stage, type StageRun } from '../types'

interface Props {
  run: Run
  onReview: (stage: Stage, decision: 'approved' | 'rejected', note: string) => void
  onCancel: () => void
}

const STAGE_LABEL: Record<Stage, string> = {
  research: 'Research',
  plan: 'Plan',
  implement: 'Implement',
  execute: 'Execute',
  verify: 'Verify',
}

/**
 * Output and diff of a stage. The polled state leaves them out, so they are fetched when first opened.
 */
function StageBodies({ runId, stage }: { runId: string; stage: StageRun }) {
  const [loaded, setLoaded] = useState<{ output: string; diff: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const requested = useRef(false)
  const output = stage.output || loaded?.output || ''
  const diff = stage.diff || loaded?.diff || ''
  const hasOutput = Boolean(stage.output) || (stage.omitted?.output ?? 0) > 0
  const hasDiff = Boolean(stage.diff) || (stage.omitted?.diff ?? 0) > 0

  const load = (open: boolean) => {
    if (!open || !stage.omitted || requested.current) return
    requested.current = true
    api
      .run(runId)
      .then(({ run }) => {
        const full = run.stages.find((entry) => entry.stage === stage.stage)
        setLoaded({ output: full?.output ?? '', diff: full?.diff ?? '' })
      })
      .catch((caught) => {
        requested.current = false
        setError(caught instanceof Error ? caught.message : 'Could not load this stage.')
      })
  }

  // A stage that ran again has new content: what was loaded belongs to the earlier attempt.
  useEffect(() => {
    requested.current = false
    setLoaded(null)
    setError(null)
  }, [stage.attemptId, stage.omitted?.output, stage.omitted?.diff])

  const body = (text: string, className?: string) =>
    text ? (
      <pre className={className}>{text}</pre>
    ) : (
      <p className={error ? 'error' : 'meta'} role="status">
        {error ?? 'Loading…'}
      </p>
    )

  return (
    <>
      {hasOutput && (
        <details onToggle={(event) => load(event.currentTarget.open)}>
          <summary>Output</summary>
          {body(output)}
        </details>
      )}
      {hasDiff && (
        <details onToggle={(event) => load(event.currentTarget.open)}>
          <summary>Diff</summary>
          {body(diff, 'diff')}
        </details>
      )}
    </>
  )
}

function StageCard({
  runId,
  stage,
  onReview,
}: {
  runId: string
  stage: StageRun
  onReview: Props['onReview']
}) {
  const [note, setNote] = useState('')

  return (
    <li className={`stage ${stage.status}`}>
      <header>
        <h4>{STAGE_LABEL[stage.stage]}</h4>
        <span className="agent">{stage.agentId}</span>
        <span className={`badge ${stage.status}`}>{stage.status.replace(/_/g, ' ')}</span>
      </header>

      {stage.error && <p className="error">{stage.error}</p>}

      {(stage.autoReviews ?? []).length > 0 && (
        <details className="auto-reviews" open={stage.autoReviews?.at(-1)?.verdict !== 'pass'}>
          <summary>
            Independent review: {stage.autoReviews!.map((review) => review.verdict).join(' → ')}
          </summary>
          <ol>
            {stage.autoReviews!.map((review) => (
              <li key={review.round} className={`verdict ${review.verdict}`}>
                <strong>
                  Round {review.round}: {review.verdict}
                </strong>{' '}
                <span className="meta">{review.model}</span>
                {review.checks
                  .filter((check) => !check.passed)
                  .map((check) => (
                    <p key={check.id} className="hint">
                      check {check.id}: {check.detail}
                    </p>
                  ))}
                {review.findings.length > 0 && (
                  <ul>
                    {review.findings.map((finding, index) => (
                      <li key={index}>
                        <span className="rule">{finding.severity}</span> {finding.problem}{' '}
                        {finding.evidence && <code>{finding.evidence}</code>}
                      </li>
                    ))}
                  </ul>
                )}
                {review.feedback && <p>{review.feedback}</p>}
              </li>
            ))}
          </ol>
        </details>
      )}

      {(stage.flags ?? []).length > 0 && (
        <div className="flags">
          <strong>Review required</strong>
          <ul>
            {stage.flags.map((flag, index) => (
              <li key={`${flag.file}-${index}`}>
                <span className="rule">{flag.kind.replace(/_/g, ' ')}</span> <code>{flag.file}</code>{' '}
                {flag.detail}
              </li>
            ))}
          </ul>
        </div>
      )}

      {(stage.commands ?? []).length > 0 && (
        <div className="commands">
          <strong>Commands run</strong>
          <ul>
            {stage.commands.map((command, index) => (
              <li key={`${command.command}-${index}`} className={command.exit === 0 ? 'ok' : 'bad'}>
                <code>{command.command}</code>
                <span className="exit">exit {command.exit ?? 'unknown'}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {stage.denials.length > 0 && (
        <div className="denials">
          <strong>{stage.denials.length} policy denial(s)</strong>
          <ul>
            {stage.denials.map((denial, index) => (
              <li key={`${denial.at}-${index}`}>
                <code>{denial.tool}</code> on <code>{denial.target}</code>
                <span className="rule">{denial.ruleId}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <StageBodies runId={runId} stage={stage} />

      {stage.review && (
        <p className={`review ${stage.review.decision}`}>
          Reviewer {stage.review.decision}
          {stage.review.note ? `: ${stage.review.note}` : ''}
        </p>
      )}

      {stage.status === 'awaiting_review' && (
        <div className="review-gate">
          <label htmlFor={`note-${stage.stage}`}>Reviewer reason (required)</label>
          <textarea
            id={`note-${stage.stage}`}
            rows={3}
            value={note}
            placeholder="Why are you approving or rejecting this stage?"
            onChange={(event) => setNote(event.target.value)}
          />
          <div className="row">
            <button
              type="button"
              className="primary"
              disabled={note.trim().length < 3}
              onClick={() => onReview(stage.stage, 'approved', note.trim())}
            >
              Approve and continue
            </button>
            <button
              type="button"
              className="danger"
              disabled={note.trim().length < 3}
              onClick={() => onReview(stage.stage, 'rejected', note.trim())}
            >
              Reject and stop
            </button>
          </div>
        </div>
      )}
    </li>
  )
}

export function RunTimeline({ run, onReview, onCancel }: Props) {
  const active = isActiveRun(run)
  const repairs = run.repairs ?? []

  return (
    <article className="run">
      <header>
        <div>
          <h3>{run.task}</h3>
          <p className="meta">
            {run.id} · {run.repositoryName} · policy v{run.policyVersion}
          </p>
        </div>
        <div className="row">
          <span className={`badge ${run.status}`}>{run.status.replace(/_/g, ' ')}</span>
          <Link className="button" to={`/runs/${run.id}`}>
            Inspect run
          </Link>
          <button type="button" onClick={() => void api.downloadEvidence(run.id, 'markdown')}>
            Evidence (.md)
          </button>
          <button type="button" onClick={() => void api.downloadEvidence(run.id, 'json')}>
            Evidence (.json)
          </button>
          {active && (
            <button type="button" className="danger" onClick={onCancel}>
              Stop run
            </button>
          )}
        </div>
      </header>
      {run.scope && run.scope.skipped.length > 0 && (
        <p className="meta" data-testid="run-scope">
          Stages chosen for this request: {run.scope.stages.join(', ')}. Not needed:{' '}
          {run.scope.skipped.join(', ')}. {run.scope.reason}
        </p>
      )}
      {run.escalation && (
        <div className="banner warn" role="status">
          <strong>Escalated: {run.escalation.reason.replace(/_/g, ' ')}.</strong> {run.escalation.detail}
        </div>
      )}
      {repairs.length > 0 && (
        <details className="repairs">
          <summary>{repairs.length} repair attempt(s)</summary>
          <ol>
            {repairs.map((repair) => (
              <li key={repair.attempt}>
                Attempt {repair.attempt} after{' '}
                {repair.failedCommands
                  .map((command) => `${command.command} (exit ${command.exit ?? 'unknown'})`)
                  .join(', ')}
              </li>
            ))}
          </ol>
        </details>
      )}
      <ol className="stages">
        {run.stages.map((stage) => (
          <StageCard key={stage.stage} runId={run.id} stage={stage} onReview={onReview} />
        ))}
      </ol>
    </article>
  )
}
