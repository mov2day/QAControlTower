import { useRef, useState } from 'react'
import { api } from '../../api'
import { can, type Permission } from '../../lib/permissions'
import { STAGE_LABEL } from '../../lib/trace'
import { isActiveRun, type ControlRequest, type Role, type Run } from '../../types'

interface Props {
  run: Run
  role: Role
  /** Called after any control call so the page shows the Tower's answer, not a guess. */
  onChanged: () => Promise<void> | void
}

interface Failure {
  message: string
  stale: boolean
}

const newRequestId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? `ui-${crypto.randomUUID()}`
    : `ui-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

const REQUEST_STATE: Record<ControlRequest['status'], string> = {
  acknowledged: 'recorded, not yet in effect',
  completed: 'done',
  rejected: 'refused',
}

const NOTICE: Partial<Record<Run['status'], string>> = {
  pause_requested: 'Pause requested. The operation already running will finish; nothing new starts after it.',
  paused: 'Paused at a safe boundary. Nothing runs until an owner or admin resumes it.',
  cancelling: 'Stop requested. Waiting for the runtime to confirm; no further stage will start.',
  recovery_required:
    'The Tower restarted while this run was in flight. What happened to the interrupted work is unknown, so nothing will run again until an owner or admin resumes it.',
}

/** Offers only what the signed-in role may do and the run’s state allows; the API enforces the same rules. */
export function RunControls({ run, role, onChanged }: Props) {
  const [reason, setReason] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  // One request id per distinct decision, so a retry after a dropped connection is recognised, not repeated.
  const ids = useRef(new Map<string, string>())

  const control = run.control ?? { revision: 0, pause: 'none' as const, requests: [] }
  const waiting = run.stages.find((stage) => stage.status === 'awaiting_review')
  const repairAsked = run.escalation?.reason === 'repair_authorization'
  const held = control.pause === 'held'
  const active = isActiveRun(run)
  const trimmed = reason.trim()

  const allowed = (permission: Permission) => can(role, permission)
  const why = (permission: Permission, label: string) =>
    allowed(permission) ? undefined : `Your role (${role}) cannot ${label}.`

  const perform = async (
    action: string,
    minimum: number,
    call: (options: { requestId: string; expectedRevision: number }) => Promise<unknown>,
  ) => {
    if (pending) return
    if (trimmed.length < minimum) {
      setFailure({
        message: `Give a reason of at least ${minimum} characters. It becomes part of the permanent record.`,
        stale: false,
      })
      return
    }
    const key = `${action}:${control.revision}:${trimmed}`
    let requestId = ids.current.get(key)
    if (!requestId) {
      requestId = newRequestId()
      ids.current.set(key, requestId)
    }
    setPending(action)
    setFailure(null)
    try {
      await call({ requestId, expectedRevision: control.revision })
      setReason('')
      await onChanged()
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'The request failed.'
      setFailure({ message, stale: /changed since you loaded|replaced; your decision/.test(message) })
    } finally {
      setPending(null)
    }
  }

  const reload = async () => {
    setFailure(null)
    ids.current.clear()
    await onChanged()
  }

  const recent = control.requests.slice(-5).reverse()
  if (!active && recent.length === 0) return null

  const canPause = active && (run.status === 'running' || (run.status === 'awaiting_review' && !held))
  const canResume =
    run.status === 'paused' ||
    run.status === 'recovery_required' ||
    (run.status === 'awaiting_review' && held)

  return (
    <section className="run-controls" aria-label="Run controls">
      <h3>Controls</h3>
      {NOTICE[run.status] && (
        <p className={`banner ${run.status === 'recovery_required' ? 'warn' : ''}`} role="status">
          {NOTICE[run.status]}
        </p>
      )}
      {run.status === 'recovery_required' && run.control?.recovery && (
        <p className="hint">
          Interrupted stage(s):{' '}
          {run.control.recovery.interruptedStages.map((stage) => STAGE_LABEL[stage]).join(', ') ||
            'none in flight'}
          . Resuming runs them again as a new attempt and keeps the interrupted one.
        </p>
      )}
      {held && run.status === 'awaiting_review' && (
        <p className="banner warn" role="status">
          An operator hold is in force. Approving the gate records the decision but does not resume the run.
        </p>
      )}

      {active && (
        <>
          <label htmlFor="control-reason">
            {waiting ? `Reason for deciding on ${STAGE_LABEL[waiting.stage]}, pausing or stopping` : 'Reason'}
          </label>
          <textarea
            id="control-reason"
            rows={2}
            value={reason}
            placeholder="Why are you doing this? It is recorded with your name."
            onChange={(event) => setReason(event.target.value)}
          />
        </>
      )}

      {failure && (
        <p className="banner error" role="alert">
          {failure.message}{' '}
          {failure.stale && (
            <button type="button" className="link" onClick={() => void reload()}>
              Reload the run
            </button>
          )}
        </p>
      )}

      <div className="row">
        {waiting && !repairAsked && (
          <button
            type="button"
            className="primary"
            disabled={!allowed('run:review') || pending !== null}
            title={why('run:review', 'review runs')}
            onClick={() =>
              void perform('review', 3, (options) =>
                api.review(run.id, waiting.stage, 'approved', trimmed, {
                  ...options,
                  attemptId: waiting.attemptId ?? undefined,
                }),
              )
            }
          >
            {pending === 'review' ? 'Recording…' : 'Approve and continue'}
          </button>
        )}
        {waiting && repairAsked && (
          <button
            type="button"
            className="primary"
            disabled={!allowed('run:repair') || pending !== null}
            title={why('run:repair', 'authorize repairs')}
            onClick={() =>
              void perform('repair', 8, (options) => api.authorizeRepair(run.id, trimmed, options))
            }
          >
            {pending === 'repair' ? 'Recording…' : 'Authorize repair attempt'}
          </button>
        )}
        {waiting && (
          <button
            type="button"
            className="danger"
            disabled={!allowed('run:review') || pending !== null}
            title={why('run:review', 'review runs')}
            onClick={() =>
              void perform('review', 3, (options) =>
                api.review(run.id, waiting.stage, 'rejected', trimmed, {
                  ...options,
                  attemptId: waiting.attemptId ?? undefined,
                }),
              )
            }
          >
            Reject and stop
          </button>
        )}
        {canPause && (
          <button
            type="button"
            disabled={!allowed('run:pause') || pending !== null}
            title={why('run:pause', 'pause runs')}
            onClick={() => void perform('pause', 8, (options) => api.pauseRun(run.id, trimmed, options))}
          >
            {pending === 'pause' ? 'Requesting…' : 'Pause at next boundary'}
          </button>
        )}
        {canResume && (
          <button
            type="button"
            className="primary"
            disabled={!allowed('run:resume') || pending !== null}
            title={why('run:resume', 'resume runs')}
            onClick={() => void perform('resume', 8, (options) => api.resumeRun(run.id, trimmed, options))}
          >
            {pending === 'resume'
              ? 'Resuming…'
              : run.status === 'recovery_required'
                ? 'Resume and re-run interrupted work'
                : 'Resume'}
          </button>
        )}
        {active && run.status !== 'cancelling' && (
          <button
            type="button"
            className="danger"
            disabled={!allowed('run:cancel') || pending !== null}
            title={why('run:cancel', 'stop runs')}
            onClick={() => void perform('stop', 3, (options) => api.cancelRun(run.id, trimmed, options))}
          >
            {pending === 'stop' ? 'Stopping…' : 'Stop run'}
          </button>
        )}
      </div>
      {active && (
        <p className="hint">
          Stopping prevents later stages. It does not undo what already ran, and may not end processes a
          command already started.
        </p>
      )}
      {active && !allowed('run:review') && !allowed('run:cancel') && (
        <p className="hint">You have read-only access ({role}).</p>
      )}

      {pending && (
        <p className="hint" role="status">
          Request sent, waiting for the Tower to acknowledge it…
        </p>
      )}

      {recent.length > 0 && (
        <details open={recent.some((request) => request.status === 'acknowledged')}>
          <summary>Recent interventions (revision {control.revision})</summary>
          <ol className="control-log">
            {recent.map((request) => (
              <li key={request.requestId}>
                <strong>{request.action}</strong> by {request.actor} — <em>{request.reason}</em>{' '}
                <span className={`badge ${request.status === 'completed' ? 'ok' : 'warn'}`}>
                  {REQUEST_STATE[request.status]}
                </span>
                <br />
                <span className="hint">
                  {request.result}
                  {request.runtime && (
                    <>
                      {' '}
                      Runtime{' '}
                      {request.runtime.acknowledged === null
                        ? 'had no active session to abort'
                        : request.runtime.acknowledged
                          ? 'accepted the abort'
                          : `did not confirm ${request.runtime.unconfirmedSessions.length} session(s)`}
                      .
                    </>
                  )}
                </span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  )
}
