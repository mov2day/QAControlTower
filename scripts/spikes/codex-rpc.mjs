// THROWAWAY spike helper, not product code. A minimal JSON-RPC client for `codex app-server` over stdio, shared
// by the Codex probes in this folder. Each probe gives it a throwaway CODEX_HOME; the person's ~/.codex is
// never read or written. A probe that needs a model uses the Tower's own Codex home instead (`CT_CODEX_HOME`, else
// data/codex-home), which the person signed in to once with `codex login`; it never copies credentials and never
// uses an API key. Without that sign-in the probe stops and prints the command to run.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const codexVersion = () => spawnSync('codex', ['--version'], { encoding: 'utf8' }).stdout.trim()

/**
 * The Tower's Codex home, for probes that need a model, with the probe's config.toml written into it (the
 * driver rewrites that file whenever it starts). Exits with the login command when it is not signed in with
 * ChatGPT.
 */
export function signedInHome({ config = '' } = {}) {
  const home = process.env.CT_CODEX_HOME ?? join(process.cwd(), 'data', 'codex-home')
  const status = spawnSync('codex', ['login', 'status'], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, CODEX_HOME: home },
    encoding: 'utf8',
  })
  if (status.status !== 0 || !/chatgpt/i.test(`${status.stdout}${status.stderr}`)) {
    console.error(
      `Not signed in to Codex for the Tower. Run this once, in a terminal, and sign in with your ChatGPT account:\n  CODEX_HOME='${home}' codex login`,
    )
    process.exit(2)
  }
  writeFileSync(join(home, 'config.toml'), config)
  return home
}

/**
 * Starts `codex app-server` and returns a caller. `onRequest(method, params)` answers server-to-client requests
 * (approvals, dynamic tool calls); `onNotification(method, params)` sees every notification.
 */
export async function appServer({
  codexHome,
  cwd,
  args = [],
  env = process.env,
  onRequest = async () => null,
  onNotification = () => {},
}) {
  const child = spawn('codex', [...args, 'app-server'], {
    cwd,
    env: { ...env, CODEX_HOME: codexHome },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (d) => (stderr += d))
  let buf = ''
  let id = 0
  const waits = {}
  const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  child.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      let m
      try {
        m = JSON.parse(line)
      } catch {
        continue
      }
      if (m.method && m.id != null) {
        Promise.resolve(onRequest(m.method, m.params)).then(
          (result) => send({ id: m.id, result }),
          (error) => send({ id: m.id, error: { code: -32000, message: String(error?.message ?? error) } }),
        )
      } else if (m.method) onNotification(m.method, m.params)
      else if (m.id != null && waits[m.id]) waits[m.id](m)
    }
  })
  const call = (method, params) =>
    new Promise((resolve) => {
      const n = ++id
      waits[n] = resolve
      send({ id: n, method, params })
    })
  const init = await call('initialize', {
    clientInfo: { name: 'ct-spike', version: '0' },
    capabilities: { experimentalApi: true },
  })
  if (init.error) throw new Error(`initialize: ${init.error.message}`)
  send({ method: 'initialized' })
  return { call, close: () => child.kill(), stderr: () => stderr }
}

/** Starts a turn and resolves with the completed turn and every item seen, in order. */
export function runTurn(server, events, threadId, params, timeoutMs = 240_000) {
  return new Promise(async (resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('turn timed out')), timeoutMs)
    events.onTurnCompleted = (turn) => {
      clearTimeout(timer)
      resolve(turn)
    }
    const r = await server.call('turn/start', { threadId, ...params })
    if (r.error) {
      clearTimeout(timer)
      reject(new Error(`turn/start: ${r.error.message}`))
    }
  })
}

export const text = (t) => [{ type: 'text', text: t, text_elements: [] }]
