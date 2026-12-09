import type { Transport } from '../runtime/codex/app-server.js'

type Handler = (params: any) => unknown | Promise<unknown>

/**
 * A scripted stand-in for `codex app-server`, in memory: no process, no model, no network. Tests register a
 * handler per method, push notifications, and send server-to-client requests (approvals, tool calls) whose
 * answers they can await.
 */
export class FakeCodexServer {
  readonly received: { method: string; params: any }[] = []
  readonly transport: Transport
  private readonly handlers = new Map<string, Handler>()
  private readonly answers = new Map<number, (message: any) => void>()
  private lineListeners: ((line: string) => void)[] = []
  private closeListeners: ((reason: string) => void)[] = []
  private nextId = 1000
  closed = false

  constructor() {
    this.on('initialize', () => ({ userAgent: 'fake-codex/0.165.0' }))
    this.transport = {
      send: (line) => this.receive(line),
      onLine: (listener) => this.lineListeners.push(listener),
      onClose: (listener) => this.closeListeners.push(listener),
      close: () => this.close('closed by client'),
    }
  }

  on(method: string, handler: Handler) {
    this.handlers.set(method, handler)
    return this
  }

  notify(method: string, params: unknown) {
    this.emit({ method, params })
  }

  /** A server-to-client request; resolves with the client's result, rejects with its error. */
  request(method: string, params: unknown): Promise<any> {
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      this.answers.set(id, (message) =>
        message.error ? reject(new Error(message.error.message)) : resolve(message.result),
      )
      this.emit({ id, method, params })
    })
  }

  close(reason = 'fake server exited') {
    if (this.closed) return
    this.closed = true
    for (const listener of this.closeListeners) listener(reason)
  }

  calls(method: string) {
    return this.received.filter((entry) => entry.method === method).map((entry) => entry.params)
  }

  private emit(message: Record<string, unknown>) {
    const line = JSON.stringify({ jsonrpc: '2.0', ...message })
    queueMicrotask(() => {
      for (const listener of this.lineListeners) listener(line)
    })
  }

  private receive(line: string) {
    const message = JSON.parse(line)
    if (message.method === undefined) {
      this.answers.get(message.id)?.(message)
      this.answers.delete(message.id)
      return
    }
    this.received.push({ method: message.method, params: message.params })
    if (message.id === undefined) return
    const handler = this.handlers.get(message.method)
    Promise.resolve()
      .then(() => {
        if (!handler) throw new Error(`no handler for ${message.method}`)
        return handler(message.params)
      })
      .then(
        (result) => this.emit({ id: message.id, result: result ?? null }),
        (error: Error) => this.emit({ id: message.id, error: { code: -32600, message: error.message } }),
      )
  }
}
