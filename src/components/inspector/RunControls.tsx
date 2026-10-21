import { useState } from 'react'
import { can } from '../../lib/permissions'
import { STAGE_LABEL } from '../../lib/trace'
import type { Role, Run } from '../../types'

interface Props {
  run: Run
  role: Role
  busy: boolean
  onReview: (stage: Run['stages'][number]['stage'], decision: 'approved' | 'rejected', note: string) => void
  onStop: () => void
}

/** Offers only what the signed-in role may do; the API enforces the same rules. */
export function RunControls({ run, role, busy, onReview, onStop }: Props) {
  const [note, setNote] = useState('')
  const waiting = run.stages.find((stage) => stage.status === 'awaiting_review')
  const active = run.status === 'running' || run.status === 'awaiting_review'
  const mayReview = can(role, 'run:review')
  const mayStop = can(role, 'run:cancel')
  if (!waiting && !active) return null

  return (
    <section className="run-controls" aria-label="Run controls">
      <h3>Controls</h3>
      {waiting && (
        <div className="review-gate">
          <p>
            <strong>{STAGE_LABEL[waiting.stage]}</strong> is waiting for a human decision.
          </p>
          <label htmlFor="control-note">Reason</label>
          <textarea
            id="control-note"
            rows={3}
            value={note}
            disabled={!mayReview}
            placeholder="Why are you approving or rejecting this stage?"
            onChange={(event) => setNote(event.target.value)}
          />
          <div className="row">
            <button
              type="button"
              className="primary"
              disabled={!mayReview || busy}
              title={mayReview ? undefined : 'Your role cannot review runs.'}
              onClick={() => onReview(waiting.stage, 'approved', note)}
            >
              Approve and continue
            </button>
            <button
              type="button"
              className="danger"
              disabled={!mayReview || busy}
              title={mayReview ? undefined : 'Your role cannot review runs.'}
              onClick={() => onReview(waiting.stage, 'rejected', note)}
            >
              Reject and stop
            </button>
          </div>
        </div>
      )}
      {active && (
        <div className="row">
          <button
            type="button"
            className="danger"
            disabled={!mayStop || busy}
            title={mayStop ? undefined : 'Your role cannot stop runs.'}
            onClick={onStop}
          >
            Stop run
          </button>
          <span className="hint">
            Stopping prevents later stages. It does not undo what already ran, and may not end processes a
            command already started.
          </span>
        </div>
      )}
      {!mayReview && !mayStop && <p className="hint">You have read-only access ({role}).</p>}
    </section>
  )
}
