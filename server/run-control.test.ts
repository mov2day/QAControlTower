import { describe, expect, it } from 'vitest'
import type { Run, RunStatus } from '../src/types.js'
import {
  ControlError,
  checkRevision,
  complete,
  controlOf,
  reachPause,
  replayOf,
  requestPause,
  requestResume,
  requestStop,
  type ControlContext,
  type ResumeEnvironment,
} from './run-control.js'

const run = (status: RunStatus, stages: Partial<Run['stages'][number]>[] = []): Run =>
  ({
    id: 'run_1',
    status,
    stages: stages.map((s) => ({ stage: 'execute', status: 'passed', ...s })),
  }) as unknown as Run

const ctx = (over: Partial<ControlContext> = {}): ControlContext => ({
  requestId: 'req-1',
  actor: 'alice (owner)',
  reason: 'Investigating a failing test',
  ...over,
})

const env = (over: Partial<ResumeEnvironment> = {}): ResumeEnvironment => ({
  bindingRevoked: false,
  emergencyDeny: false,
  policyChanged: false,
  storageDegraded: false,
  ...over,
})

describe('pause', () => {
  it('on a running run is only requested until the boundary is reached', () => {
    const target = run('running')
    const request = requestPause(target, ctx())
    expect(target.status).toBe('pause_requested')
    expect(request).toMatchObject({
      status: 'acknowledged',
      fromStatus: 'running',
      completedAt: null,
      revisionBefore: 0,
      revisionAfter: 1,
    })
    expect(request.result).toMatch(/already running will finish/)

    reachPause(target, 'before Verify')
    expect(target.status).toBe('paused')
    expect(controlOf(target).pause).toBe('held')
    expect(controlOf(target).requests[0]).toMatchObject({
      status: 'completed',
      result: 'Paused before Verify.',
      toStatus: 'paused',
    })
  })

  it('on a run waiting for review keeps the gate and records the hold', () => {
    const target = run('awaiting_review')
    const request = requestPause(target, ctx())
    expect(target.status).toBe('awaiting_review')
    expect(controlOf(target).pause).toBe('held')
    expect(request.status).toBe('completed')
    expect(request.result).toMatch(/approving it will not resume/)
  })

  it('refuses a second hold on a run already held at a gate', () => {
    const target = run('awaiting_review')
    requestPause(target, ctx())
    expect(() => requestPause(target, ctx({ requestId: 'again' }))).toThrow(/already on hold/)
  })

  it.each<RunStatus>(['pause_requested', 'paused'])('is refused when already %s', (status) => {
    expect(() => requestPause(run(status), ctx())).toThrow(/already/)
  })

  it.each<RunStatus>(['passed', 'failed', 'cancelled', 'cancelling', 'recovery_required'])(
    'is refused for a %s run',
    (status) => {
      expect(() => requestPause(run(status), ctx())).toThrowError(ControlError)
    },
  )
})

describe('resume', () => {
  const paused = () => {
    const target = run('running')
    requestPause(target, ctx({ requestId: 'p' }))
    reachPause(target, 'before Plan')
    return target
  }

  it('continues a paused run and bumps the revision', () => {
    const target = paused()
    const { mode, request } = requestResume(target, ctx({ requestId: 'r' }), env())
    expect(mode).toBe('continue')
    expect(target.status).toBe('running')
    expect(controlOf(target)).toMatchObject({ pause: 'none', revision: 3 })
    expect(request.fromStatus).toBe('paused')
  })

  it.each([
    ['bindingRevoked', /revoked/],
    ['emergencyDeny', /emergency deny/],
    ['policyChanged', /republished/],
    ['storageDegraded', /degraded/],
  ] as const)('refuses while %s', (flag, message) => {
    const target = paused()
    expect(() => requestResume(target, ctx({ requestId: 'r' }), env({ [flag]: true }))).toThrow(message)
    expect(target.status).toBe('paused')
    expect(controlOf(target).revision).toBe(2)
  })

  it('refuses a paused run that still has a pending review gate', () => {
    const target = paused()
    target.stages = [{ stage: 'plan', status: 'awaiting_review' }] as Run['stages']
    expect(() => requestResume(target, ctx({ requestId: 'r' }), env())).toThrow(
      /review gate is still pending/,
    )
  })

  it('only clears the hold when a review gate is the reason the run is waiting', () => {
    const target = run('awaiting_review')
    requestPause(target, ctx({ requestId: 'p' }))
    const { mode } = requestResume(target, ctx({ requestId: 'r' }), env())
    expect(mode).toBe('unhold')
    expect(target.status).toBe('awaiting_review')
    expect(controlOf(target).pause).toBe('none')
  })

  it('recovers an interrupted run only by explicit request, as a new attempt', () => {
    const target = run('recovery_required')
    const { mode, request } = requestResume(target, ctx(), env())
    expect(mode).toBe('recover')
    expect(target.status).toBe('running')
    expect(request.result).toMatch(/run again as a new attempt/)
  })

  it.each<RunStatus>(['running', 'passed', 'cancelling'])('is refused for a %s run', (status) => {
    expect(() => requestResume(run(status), ctx(), env())).toThrow(/nothing to resume/)
  })
})

describe('stop', () => {
  it('records intent first and is completed only when the runtime has answered', () => {
    const target = run('running')
    const request = requestStop(target, ctx())
    expect(target.status).toBe('cancelling')
    expect(request.status).toBe('acknowledged')
    target.status = 'cancelled'
    complete(target, 'stop', 'Stopped. The runtime did not confirm session ses_1.', {
      runtime: { acknowledged: false, unconfirmedSessions: ['ses_1'] },
    })
    expect(controlOf(target).requests[0]).toMatchObject({
      status: 'completed',
      toStatus: 'cancelled',
      runtime: { acknowledged: false, unconfirmedSessions: ['ses_1'] },
    })
  })

  it.each<RunStatus>(['paused', 'pause_requested', 'awaiting_review', 'recovery_required'])(
    'works from %s',
    (status) => {
      expect(requestStop(run(status), ctx()).fromStatus).toBe(status)
    },
  )

  it('is refused once finished or already stopping', () => {
    expect(() => requestStop(run('passed'), ctx())).toThrow(/already passed/)
    expect(() => requestStop(run('cancelling'), ctx())).toThrow(/already being stopped/)
  })
})

describe('idempotency and revisions', () => {
  it('returns the earlier outcome for a retry and refuses a reused id for something else', () => {
    const target = run('running')
    const request = requestPause(target, ctx())
    expect(replayOf(target, 'pause', ctx())).toBe(request)
    expect(() => replayOf(target, 'stop', ctx())).toThrow(/already used/)
    expect(() => replayOf(target, 'pause', ctx({ reason: 'something else entirely' }))).toThrow(
      /already used/,
    )
    expect(replayOf(target, 'pause', ctx({ requestId: 'fresh' }))).toBeNull()
  })

  it('rejects an action based on a stale revision, naming both numbers', () => {
    const target = run('running')
    requestPause(target, ctx())
    expect(() => checkRevision(target, ctx({ expectedRevision: 0 }))).toThrow(
      /revision 1, you were looking at 0/,
    )
    expect(() => checkRevision(target, ctx({ expectedRevision: 1 }))).not.toThrow()
    expect(() => checkRevision(target, ctx())).not.toThrow()
  })

  it('keeps the request history bounded', () => {
    const target = run('running')
    for (let i = 0; i < 130; i++) {
      target.status = 'running'
      requestPause(target, ctx({ requestId: `r${i}` }))
    }
    expect(controlOf(target).requests).toHaveLength(100)
    expect(controlOf(target).revision).toBe(130)
  })
})
