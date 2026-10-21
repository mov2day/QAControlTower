import type { ControlAction, ControlRequest, Run, RunControl, RunStatus } from '../src/types.js'

/** A refused control request. `status` is the HTTP status the API answers with. */
export class ControlError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 = 409,
    readonly code: string = 'conflict',
  ) {
    super(message)
    this.name = 'ControlError'
  }
}

export interface ControlContext {
  requestId: string
  actor: string
  actorId?: string | null
  actorRole?: string | null
  reason: string
  expectedRevision?: number | null
}

/** Facts about the world a resume must check; gathered by the caller so this module stays pure. */
export interface ResumeEnvironment {
  bindingRevoked: boolean
  emergencyDeny: boolean
  /** The policy version the run was started under no longer matches the published one. */
  policyChanged: boolean
  storageDegraded: boolean
}

const MAX_REQUESTS = 100
const TERMINAL: RunStatus[] = ['passed', 'failed', 'denied', 'cancelled']

export const isTerminal = (status: RunStatus) => TERMINAL.includes(status)

export function controlOf(run: Run): RunControl {
  run.control ??= { revision: 0, pause: 'none', requests: [] }
  return run.control
}

/** A retry of a request already handled returns the earlier outcome; reusing the id for something else is refused. */
export function replayOf(run: Run, action: ControlAction, ctx: ControlContext): ControlRequest | null {
  const existing = controlOf(run).requests.find((entry) => entry.requestId === ctx.requestId)
  if (!existing) return null
  if (existing.action !== action || existing.reason !== ctx.reason || existing.actor !== ctx.actor) {
    throw new ControlError(
      'That request id was already used for a different request. Use a new one.',
      409,
      'request_id_reused',
    )
  }
  return existing
}

export function checkRevision(run: Run, ctx: ControlContext): void {
  const control = controlOf(run)
  if (
    ctx.expectedRevision !== null &&
    ctx.expectedRevision !== undefined &&
    ctx.expectedRevision !== control.revision
  ) {
    throw new ControlError(
      `This run changed since you loaded it (revision ${control.revision}, you were looking at ${ctx.expectedRevision}). Reload it and decide again.`,
      409,
      'stale_revision',
    )
  }
}

interface RecordOptions {
  status?: 'acknowledged' | 'completed'
  stage?: ControlRequest['stage']
  attemptId?: string | null
  runtime?: ControlRequest['runtime']
}

/** Appends the request and moves the revision forward; the caller has already applied the state change. */
export function record(
  run: Run,
  action: ControlAction,
  ctx: ControlContext,
  fromStatus: RunStatus,
  result: string,
  options: RecordOptions = {},
  now = new Date(),
): ControlRequest {
  const control = controlOf(run)
  const at = now.toISOString()
  const status = options.status ?? 'completed'
  const request: ControlRequest = {
    requestId: ctx.requestId,
    action,
    actor: ctx.actor,
    actorId: ctx.actorId ?? null,
    actorRole: ctx.actorRole ?? null,
    reason: ctx.reason,
    expectedRevision: ctx.expectedRevision ?? null,
    stage: options.stage ?? null,
    attemptId: options.attemptId ?? null,
    requestedAt: at,
    acknowledgedAt: at,
    completedAt: status === 'completed' ? at : null,
    status,
    result,
    revisionBefore: control.revision,
    revisionAfter: control.revision + 1,
    fromStatus,
    toStatus: run.status,
    ...(options.runtime ? { runtime: options.runtime } : {}),
  }
  control.revision += 1
  control.requests.push(request)
  if (control.requests.length > MAX_REQUESTS)
    control.requests.splice(0, control.requests.length - MAX_REQUESTS)
  return request
}

/** Marks an acknowledged request finished once its effect is actually in place. */
export function complete(
  run: Run,
  action: ControlAction,
  result: string,
  extra: Partial<Pick<ControlRequest, 'runtime'>> = {},
  now = new Date(),
): void {
  for (const request of controlOf(run).requests) {
    if (request.action !== action || request.status !== 'acknowledged') continue
    request.status = 'completed'
    request.completedAt = now.toISOString()
    request.result = result
    request.toStatus = run.status
    if (extra.runtime) request.runtime = extra.runtime
  }
}

/** Pause: finish what is running, start nothing new. A pending review gate is retained, not replaced. */
export function requestPause(run: Run, ctx: ControlContext): ControlRequest {
  const control = controlOf(run)
  const from = run.status
  if (run.status === 'running') {
    run.status = 'pause_requested'
    control.pause = 'requested'
    return record(
      run,
      'pause',
      ctx,
      from,
      'Pause requested. The operation already running will finish; nothing new starts after it.',
      { status: 'acknowledged' },
    )
  }
  if (run.status === 'awaiting_review') {
    if (control.pause === 'held') throw new ControlError('The run is already on hold.', 409, 'already_paused')
    control.pause = 'held'
    return record(
      run,
      'pause',
      ctx,
      from,
      'Hold recorded. The pending review gate is kept, and approving it will not resume the run.',
    )
  }
  if (run.status === 'pause_requested' || run.status === 'paused') {
    throw new ControlError(`The run is already ${run.status.replace(/_/g, ' ')}.`, 409, 'already_paused')
  }
  throw new ControlError(
    `A run that is ${run.status.replace(/_/g, ' ')} cannot be paused.`,
    409,
    'not_pausable',
  )
}

/** The safe boundary was reached: from here nothing new runs until someone resumes. */
export function reachPause(run: Run, boundary: string, now = new Date()): void {
  const control = controlOf(run)
  run.status = 'paused'
  control.pause = 'held'
  control.revision += 1
  complete(run, 'pause', `Paused ${boundary}.`, {}, now)
}

export type ResumeMode = 'continue' | 'unhold' | 'recover'

/** Checks that continuing is still allowed, and says how. Revocation, emergency deny and a changed policy always win. */
export function checkResume(run: Run, env: ResumeEnvironment): ResumeMode {
  const control = controlOf(run)
  if (run.status === 'awaiting_review' && control.pause === 'held') return 'unhold'
  if (run.status !== 'paused' && run.status !== 'recovery_required') {
    throw new ControlError(
      `A run that is ${run.status.replace(/_/g, ' ')} is not paused, so there is nothing to resume.`,
      409,
      'not_paused',
    )
  }
  if (env.bindingRevoked)
    throw new ControlError('The binding was revoked, so the run cannot continue.', 409, 'revoked')
  if (env.emergencyDeny)
    throw new ControlError('An emergency deny is in force; the run cannot continue.', 409, 'emergency_deny')
  if (env.policyChanged)
    throw new ControlError(
      'The policy was republished since this run started. Stop it and start a new run under the new policy.',
      409,
      'policy_changed',
    )
  if (env.storageDegraded)
    throw new ControlError(
      'Storage is degraded: the Tower cannot record evidence durably, so it will not continue yet.',
      409,
      'storage_degraded',
    )
  if (run.stages.some((stage) => stage.status === 'awaiting_review'))
    throw new ControlError('A review gate is still pending. Approve or reject it first.', 409, 'gate_pending')
  return run.status === 'recovery_required' ? 'recover' : 'continue'
}

export function requestResume(
  run: Run,
  ctx: ControlContext,
  env: ResumeEnvironment,
): { request: ControlRequest; mode: ResumeMode } {
  const from = run.status
  const mode = checkResume(run, env)
  const control = controlOf(run)
  control.pause = 'none'
  if (mode === 'unhold') {
    return {
      mode,
      request: record(
        run,
        'resume',
        ctx,
        from,
        'Hold cleared. The review gate is still pending and needs a decision.',
      ),
    }
  }
  run.status = 'running'
  return {
    mode,
    request: record(
      run,
      'resume',
      ctx,
      from,
      mode === 'recover'
        ? 'Resumed after restart: the interrupted work is run again as a new attempt.'
        : 'Resumed from the confirmed boundary.',
    ),
  }
}

/** Stop is recorded before anything is aborted, so the intent survives a failure partway through. */
export function requestStop(run: Run, ctx: ControlContext): ControlRequest {
  if (isTerminal(run.status))
    throw new ControlError(`The run already ${run.status}.`, 409, 'already_finished')
  if (run.status === 'cancelling')
    throw new ControlError('The run is already being stopped.', 409, 'already_stopping')
  const from = run.status
  run.status = 'cancelling'
  controlOf(run).pause = 'none'
  return record(
    run,
    'stop',
    ctx,
    from,
    'Stop requested. No further stage will start; waiting for the runtime to confirm.',
    {
      status: 'acknowledged',
    },
  )
}
