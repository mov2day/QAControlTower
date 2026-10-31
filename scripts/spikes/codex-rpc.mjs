// THROWAWAY spike helper, not product code. A minimal JSON-RPC client for `codex app-server` over stdio, shared
// by the Codex probes in this folder. Each probe gives it a throwaway CODEX_HOME; the person's ~/.codex is
// never written. When a probe needs a model it copies only `auth.json` from ~/.codex (the ChatGPT login) into
// that throwaway home, says so, and deletes the copy when the process exits. No API key is ever set or passed.
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const codexVersion = () => spawnSync('codex', ['--version'], { encoding: 'utf8' }).stdout.trim()

/** Deletes a copied login when the process ends, however it ends. */
export function forgetOnExit(file) {
  const forget = () => rmSync(file, { force: true })
  process.on('exit', forget)
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130))
}

/** A throwaway Codex home with the given config.toml and, when asked, the person's login copied in. */
export function throwawayHome(dir, { config = '', login = false } = {}) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'config.toml'), config)
  if (login) {
    const auth = join(homedir(), '.codex', 'auth.json')
    if (!existsSync(auth)) throw new Error('No Codex login to copy (~/.codex/auth.json is missing).')
    const copy = join(dir, 'auth.json')
    copyFileSync(auth, copy)
    forgetOnExit(copy)
  }
  return dir
}

/**
 * Starts `codex app-server` and returns a caller. `onRequest(method, params)` answers server-to-client requests
 * (approvals, dynamic tool calls); `onNotification(method, params)` sees every notification.
 */
export async function appServer({ codexHome, cwd, onRequest = async () => null, onNotification = () => {} }) {
  const child = spawn('codex', ['app-server'], {
    cwd,
    env: { ...process.env, CODEX_HOME: codexHome },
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
