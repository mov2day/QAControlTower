import { spawn } from 'node:child_process'
import type { InitializeParams } from './protocol/InitializeParams.js'

/**
 * A JSON-RPC client for `codex app-server` over stdio: one JSON message per line, requests in both directions.
 * The server asks the client (approvals, dynamic tool calls); the client's handler answers. The transport is an
 * interface so tests can script a server without starting Codex.
 */

export interface Transport {
  send(line: string): void
  onLine(listener: (line: string) => void): void
  onClose(listener: (reason: string) => void): void
  close(): void
}

export interface AppServerProcess {
  binary?: string
  codexHome: string
  cwd: string
  /** The whole environment of the process; `CODEX_HOME` is set on top of it. */
  env: Record<string, string>
}

/** Starts `codex app-server` and speaks to it over its standard streams. */
export function spawnAppServer({ binary = 'codex', codexHome, cwd, env }: AppServerProcess): Transport {
  const child = spawn(binary, ['app-server'], {
    cwd,
    env: { ...env, CODEX_HOME: codexHome },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const lines: ((line: string) => void)[] = []
  const closes: ((reason: string) => void)[] = []
  let stderr = ''
  let buffer = ''
  let closed = false
  const close = (reason: string) => {
    if (closed) return
    closed = true
    for (const listener of closes) listener(reason)
  }
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      if (line.trim()) for (const listener of lines) listener(line)
    }
  })
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-4000)
  })
  child.on('error', (error) => close(`codex app-server could not start: ${error.message}`))
  child.on('close', (code, signal) =>
    close(`codex app-server exited (${signal ?? code})${stderr ? `: ${stderr.trim().slice(-500)}` : ''}`),
  )
  return {
    send: (line) => {
      if (!closed) child.stdin.write(`${line}\n`)
    },
    onLine: (listener) => lines.push(listener),
    onClose: (listener) => closes.push(listener),
    close: () => {
      child.kill()
    },
  }
}

export interface RpcError {
  code: number
  message: string
}

export class AppServerError extends Error {
  constructor(
    readonly method: string,
    readonly rpc: RpcError,
  ) {
    super(`${method}: ${rpc.message}`)
  }
}

export interface ClientHandlers {
  /** Answers a server-to-client request. A throw becomes a JSON-RPC error. */
  onRequest?(method: string, params: unknown): Promise<unknown> | unknown
  onNotification?(method: string, params: unknown): void
  onClose?(reason: string): void
}

interface Pending {
  method: string
  resolve(value: unknown): void
  reject(error: Error): void
}

export class AppServerClient {
  private nextId = 0
  private readonly pending = new Map<number, Pending>()
  private closedReason: string | null = null

  constructor(
    private readonly transport: Transport,
    private readonly handlers: ClientHandlers = {},
  ) {
    transport.onLine((line) => this.receive(line))
    transport.onClose((reason) => this.closed(reason))
  }

  /** The handshake: experimental API on, since dynamic tools need it. */
  async initialize(clientName = 'qa-control-tower', version = '0'): Promise<unknown> {
    const params: InitializeParams = {
      clientInfo: { name: clientName, title: null, version },
      capabilities: { experimentalApi: true, requestAttestation: false },
    }
    const result = await this.call('initialize', params)
    this.write({ method: 'initialized' })
    return result
  }

  call<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.closedReason) return Promise.reject(new Error(this.closedReason))
    const id = ++this.nextId
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { method, resolve: resolve as (value: unknown) => void, reject })
      this.write({ id, method, params })
    })
  }

  notify(method: string, params?: unknown) {
    this.write(params === undefined ? { method } : { method, params })
  }

  close() {
    this.transport.close()
    this.closed('closed by the Tower')
  }

  private write(message: Record<string, unknown>) {
    this.transport.send(JSON.stringify({ jsonrpc: '2.0', ...message }))
  }

  private receive(line: string) {
    let message: {
      id?: number | string
      method?: string
      params?: unknown
      result?: unknown
      error?: RpcError
    }
    try {
      message = JSON.parse(line)
    } catch {
      return // Not protocol; app-server logs go to stderr, so this is noise.
    }
    if (message.method && message.id !== undefined) {
      const { id, method, params } = message
      Promise.resolve()
        .then(() => this.handlers.onRequest?.(method, params) ?? null)
        .then(
          (result) => this.write({ id, result }),
          (error: unknown) =>
            this.write({
              id,
              error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
            }),
        )
      return
    }
    if (message.method) {
      this.handlers.onNotification?.(message.method, message.params)
      return
    }
    const pending = typeof message.id === 'number' ? this.pending.get(message.id) : undefined
    if (!pending) return
    this.pending.delete(message.id as number)
    if (message.error) pending.reject(new AppServerError(pending.method, message.error))
    else pending.resolve(message.result)
  }

  private closed(reason: string) {
    if (this.closedReason) return
    this.closedReason = reason
    for (const pending of this.pending.values()) pending.reject(new Error(`${pending.method}: ${reason}`))
    this.pending.clear()
    this.handlers.onClose?.(reason)
  }
}
