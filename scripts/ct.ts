/**
 * ct: start and follow governed runs from a shell or a CI job.
 *
 *   ct run --binding <id or repository name> --task "<what to do>" [--scope analysis|plan|change] [--queue] [--wait]
 *   ct fire <triggerId> [--param name=value ...] [--wait]
 *   ct status <runId>
 *
 * CT_URL (default http://127.0.0.1:8787) and CT_TOKEN say where the Tower is and who is asking.
 * `ct fire` uses CT_TRIGGER_TOKEN when it is set, so a CI job needs nothing but its trigger's token.
 */
import { pathToFileURL } from 'node:url'

export type Command =
  | {
      name: 'run'
      binding: string
      task: string
      scope?: string
      queue: boolean
      wait: boolean
      timeoutMinutes: number
    }
  | { name: 'fire'; triggerId: string; params: Record<string, string>; wait: boolean; timeoutMinutes: number }
  | { name: 'status'; runId: string }

export class UsageError extends Error {}

export const USAGE = `Usage:
  ct run --binding <id or repository name> --task "<what to do>" [--scope analysis|plan|change] [--queue] [--wait] [--timeout <minutes>]
  ct fire <triggerId> [--param name=value ...] [--wait] [--timeout <minutes>]
  ct status <runId>

Environment: CT_URL (default http://127.0.0.1:8787), CT_TOKEN, and for "fire" CT_TRIGGER_TOKEN.
Exit codes: 0 passed or started, 1 failed, 2 refused or bad usage, 3 waiting for a person, 4 still running.`

export function parseArgs(argv: string[]): Command {
  const [name, ...rest] = argv
  const positional: string[] = []
  const flags = new Map<string, string[]>()
  const BOOLEAN = new Set(['queue', 'wait'])
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    const key = arg.slice(2)
    if (BOOLEAN.has(key)) flags.set(key, ['true'])
    else {
      const value = rest[++i]
      if (value === undefined) throw new UsageError(`--${key} needs a value.`)
      flags.set(key, [...(flags.get(key) ?? []), value])
    }
  }
  const one = (key: string) => flags.get(key)?.at(-1)
  const timeoutMinutes = Number(one('timeout') ?? 60)
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0)
    throw new UsageError('--timeout must be minutes.')
  const wait = flags.has('wait')

  if (name === 'run') {
    const binding = one('binding')
    const task = one('task')
    if (!binding || !task) throw new UsageError('run needs --binding and --task.')
    return { name, binding, task, scope: one('scope'), queue: flags.has('queue'), wait, timeoutMinutes }
  }
  if (name === 'fire') {
    if (positional.length !== 1) throw new UsageError('fire needs one trigger id.')
    const params: Record<string, string> = {}
    for (const pair of flags.get('param') ?? []) {
      const at = pair.indexOf('=')
      if (at < 1) throw new UsageError(`--param takes name=value, not "${pair}".`)
      params[pair.slice(0, at)] = pair.slice(at + 1)
    }
    return { name, triggerId: positional[0], params, wait, timeoutMinutes }
  }
  if (name === 'status') {
    if (positional.length !== 1) throw new UsageError('status needs one run id.')
    return { name, runId: positional[0] }
  }
  throw new UsageError(name ? `Unknown command "${name}".` : 'No command given.')
}

/** What a run's status means to a script: done well, done badly, needs a person, or still going. */
export function exitCodeFor(status: string): 0 | 1 | 3 | null {
  if (status === 'passed') return 0
  if (status === 'failed' || status === 'denied' || status === 'cancelled') return 1
  if (status === 'awaiting_review' || status === 'paused' || status === 'recovery_required') return 3
  return null
}

interface Reply {
  status: number
  body: Record<string, unknown>
}

type Send = (method: string, path: string, body?: unknown, token?: string) => Promise<Reply>

const sender =
  (base: string, defaultToken: string | undefined): Send =>
  async (method, path, body, token = defaultToken) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    return { status: response.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} }
  }

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

export interface Io {
  env: Record<string, string | undefined>
  log: (line: string) => void
  send?: Send
  pollMs?: number
}

async function follow(
  send: Send,
  runId: string,
  timeoutMinutes: number,
  io: Io,
  once = false,
): Promise<number> {
  const deadline = Date.now() + timeoutMinutes * 60_000
  let last = ''
  for (;;) {
    const reply = await send('GET', `/api/runs/${encodeURIComponent(runId)}`)
    if (reply.status !== 200) {
      io.log(`Could not read ${runId}: ${String(reply.body.error ?? reply.status)}`)
      return 2
    }
    const run = reply.body.run as { status: string; stages: { stage: string; status: string }[] }
    const line = `${run.status}: ${run.stages.map((stage) => `${stage.stage}=${stage.status}`).join(' ')}`
    if (line !== last) io.log(line)
    last = line
    const code = exitCodeFor(run.status)
    if (code !== null) {
      if (code === 3) io.log(`Run ${runId} is waiting for a person (${run.status.replace(/_/g, ' ')}).`)
      return code
    }
    // `status` reads once: 4 says the run is still going.
    if (once) return 4
    if (Date.now() >= deadline) {
      io.log(`Run ${runId} was still ${run.status} after ${timeoutMinutes} minutes.`)
      return 4
    }
    await sleep(io.pollMs ?? 5000)
  }
}

/** Runs one command and returns the exit code. */
export async function main(argv: string[], io: Io): Promise<number> {
  let command: Command
  try {
    command = parseArgs(argv)
  } catch (error) {
    io.log(error instanceof UsageError ? `${error.message}\n\n${USAGE}` : String(error))
    return 2
  }
  const base = (io.env.CT_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '')
  const send = io.send ?? sender(base, io.env.CT_TOKEN)

  if (command.name === 'status') return follow(send, command.runId, 0, io, true)

  let started: Reply
  if (command.name === 'run') {
    let bindingId = command.binding
    if (!bindingId.startsWith('bnd_')) {
      const state = await send('GET', '/api/state')
      if (state.status !== 200) {
        io.log(`Could not list repositories: ${String(state.body.error ?? state.status)}`)
        return 2
      }
      const bindings = state.body.bindings as { id: string; repositoryName: string }[]
      const matches = bindings.filter((entry) => entry.repositoryName === command.binding)
      if (matches.length !== 1) {
        io.log(
          matches.length === 0
            ? `No governed repository is named "${command.binding}".`
            : `${matches.length} governed repositories are named "${command.binding}"; use the binding id.`,
        )
        return 2
      }
      bindingId = matches[0].id
    }
    started = await send('POST', '/api/runs', {
      bindingId,
      task: command.task,
      ...(command.scope ? { scope: command.scope } : {}),
      ...(command.queue ? { queue: true } : {}),
    })
  } else {
    started = await send(
      'POST',
      `/api/triggers/${encodeURIComponent(command.triggerId)}/fire`,
      { params: command.params },
      io.env.CT_TRIGGER_TOKEN ?? io.env.CT_TOKEN,
    )
  }

  if (started.status === 202) {
    io.log('Queued: the repository has a run in progress. It starts when that one is finished.')
    return 0
  }
  if (started.status !== 201) {
    io.log(`Refused (${started.status}): ${String(started.body.error ?? 'no reason given')}`)
    return 2
  }
  const runId = String(started.body.runId ?? started.body.id)
  io.log(`Started ${runId}  ${base}/runs/${runId}`)
  if (!command.wait) return 0
  if (!io.env.CT_TOKEN && !io.send) {
    io.log('--wait needs CT_TOKEN: a trigger token can start a run but cannot read it.')
    return 0
  }
  return follow(send, runId, command.timeoutMinutes, io)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), { env: process.env, log: (line) => console.log(line) })
}
