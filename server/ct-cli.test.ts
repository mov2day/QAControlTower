// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { exitCodeFor, main, parseArgs, UsageError } from '../scripts/ct.js'

type Call = { method: string; path: string; body?: unknown; token?: string }

/** A scripted Tower: replies by "METHOD path", in order when a list is given. */
function tower(replies: Record<string, { status: number; body: Record<string, unknown> }[]>) {
  const calls: Call[] = []
  const lines: string[] = []
  const send = async (method: string, path: string, body?: unknown, token?: string) => {
    calls.push({ method, path, body, token })
    const queue = replies[`${method} ${path}`]
    if (!queue?.length) return { status: 404, body: { error: 'Not found' } }
    return queue.length > 1 ? queue.shift()! : queue[0]
  }
  const io = (env: Record<string, string> = { CT_TOKEN: 'ct_x' }) => ({
    env,
    log: (line: string) => void lines.push(line),
    send,
    pollMs: 0,
  })
  return { calls, lines, io }
}

const run = (status: string) => ({
  status: 200,
  body: { run: { status, stages: [{ stage: 'plan', status: status === 'running' ? 'running' : 'passed' }] } },
})

describe('ct arguments', () => {
  it('reads each command', () => {
    expect(parseArgs(['run', '--binding', 'shop', '--task', 'Add tests', '--queue', '--wait'])).toEqual({
      name: 'run',
      binding: 'shop',
      task: 'Add tests',
      scope: undefined,
      queue: true,
      wait: true,
      timeoutMinutes: 60,
    })
    expect(parseArgs(['fire', 'trg_1', '--param', 'pr=#12', '--param', 'branch=a=b'])).toMatchObject({
      triggerId: 'trg_1',
      params: { pr: '#12', branch: 'a=b' },
      wait: false,
    })
    expect(parseArgs(['status', 'run_1'])).toEqual({ name: 'status', runId: 'run_1' })
  })

  it('explains what is missing', () => {
    expect(() => parseArgs(['run', '--binding', 'shop'])).toThrow(UsageError)
    expect(() => parseArgs(['run', '--task'])).toThrow(/needs a value/)
    expect(() => parseArgs(['fire', 'trg_1', '--param', 'novalue'])).toThrow(/name=value/)
    expect(() => parseArgs(['fire'])).toThrow(/one trigger id/)
    expect(() => parseArgs(['deploy'])).toThrow(/Unknown command/)
    expect(() => parseArgs([])).toThrow(/No command/)
  })

  it('maps run statuses to exit codes', () => {
    expect(exitCodeFor('passed')).toBe(0)
    expect(['failed', 'denied', 'cancelled'].map(exitCodeFor)).toEqual([1, 1, 1])
    expect(['awaiting_review', 'paused', 'recovery_required'].map(exitCodeFor)).toEqual([3, 3, 3])
    expect(['running', 'pending', 'cancelling'].map(exitCodeFor)).toEqual([null, null, null])
  })
})

describe('ct run', () => {
  it('finds the repository by name, starts the run and follows it to the end', async () => {
    const t = tower({
      'GET /api/state': [{ status: 200, body: { bindings: [{ id: 'bnd_1', repositoryName: 'shop' }] } }],
      'POST /api/runs': [{ status: 201, body: { id: 'run_9' } }],
      'GET /api/runs/run_9': [run('running'), run('running'), run('passed')],
    })
    const code = await main(['run', '--binding', 'shop', '--task', 'Add cart tests', '--wait'], t.io())
    expect(code).toBe(0)
    expect(t.calls[1]).toMatchObject({ body: { bindingId: 'bnd_1', task: 'Add cart tests' } })
    expect(t.lines[0]).toMatch(/^Started run_9 /)
    // An unchanged status is printed once.
    expect(t.lines.filter((line) => line.startsWith('running'))).toHaveLength(1)
    expect(t.lines.at(-1)).toMatch(/^passed/)
  })

  it('fails the job when the run fails, and says when a person is needed', async () => {
    const failed = tower({
      'POST /api/runs': [{ status: 201, body: { id: 'run_1' } }],
      'GET /api/runs/run_1': [run('failed')],
    })
    expect(await main(['run', '--binding', 'bnd_1', '--task', 'Add cart tests', '--wait'], failed.io())).toBe(
      1,
    )

    const gated = tower({
      'POST /api/runs': [{ status: 201, body: { id: 'run_2' } }],
      'GET /api/runs/run_2': [run('awaiting_review')],
    })
    expect(await main(['run', '--binding', 'bnd_1', '--task', 'Add cart tests', '--wait'], gated.io())).toBe(
      3,
    )
    expect(gated.lines.at(-1)).toMatch(/waiting for a person \(awaiting review\)/)
  })

  it('reports a refusal, a queued run and an unknown repository', async () => {
    const refused = tower({
      'POST /api/runs': [{ status: 409, body: { error: 'Publish the binding first.' } }],
    })
    expect(await main(['run', '--binding', 'bnd_1', '--task', 'Add cart tests'], refused.io())).toBe(2)
    expect(refused.lines[0]).toBe('Refused (409): Publish the binding first.')

    const queued = tower({ 'POST /api/runs': [{ status: 202, body: { queued: { id: 'que_1' } } }] })
    expect(
      await main(['run', '--binding', 'bnd_1', '--task', 'Add cart tests', '--queue', '--wait'], queued.io()),
    ).toBe(0)
    expect(queued.calls[0].body).toMatchObject({ queue: true })
    expect(queued.lines[0]).toMatch(/^Queued/)

    const unknown = tower({ 'GET /api/state': [{ status: 200, body: { bindings: [] } }] })
    expect(await main(['run', '--binding', 'nope', '--task', 'Add cart tests'], unknown.io())).toBe(2)
    expect(await main(['run'], unknown.io())).toBe(2)
  })
})

describe('ct fire and status', () => {
  it('fires a trigger with its own token and parameters', async () => {
    const t = tower({
      'POST /api/triggers/trg_1/fire': [{ status: 201, body: { runId: 'run_5', status: 'running' } }],
    })
    const code = await main(['fire', 'trg_1', '--param', 'pr=#12'], t.io({ CT_TRIGGER_TOKEN: 'ctt_abc' }))
    expect(code).toBe(0)
    expect(t.calls[0]).toMatchObject({ token: 'ctt_abc', body: { params: { pr: '#12' } } })
    expect(t.lines[0]).toMatch(/^Started run_5 /)
  })

  it('reports where a run stands without waiting', async () => {
    const t = tower({ 'GET /api/runs/run_5': [run('running')] })
    expect(await main(['status', 'run_5'], t.io())).toBe(4)
    const done = tower({ 'GET /api/runs/run_5': [run('passed')] })
    expect(await main(['status', 'run_5'], done.io())).toBe(0)
    const missing = tower({})
    expect(await main(['status', 'run_x'], missing.io())).toBe(2)
  })
})
