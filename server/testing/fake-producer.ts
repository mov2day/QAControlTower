import { randomUUID } from 'node:crypto'
import { signPluginRequest } from '../security.js'
import type { TraceBatch, TraceEventInput } from '../trace-events.js'

/**
 * Deterministic stand-in for the deployed plugin: builds the event stream a small governed run
 * would produce, and can deliver it signed exactly as the plugin does. Used by tests and by
 * `verify` scripts so ingestion behaviour can be repeated without a model or a provider.
 */
export interface FakeProducerOptions {
  producerId?: string
  sessionId: string
  parentSessionId?: string
  agentId?: string
  /** Fixed clock so output is repeatable. */
  start?: Date
}

export class FakeProducer {
  readonly producerId: string
  private seq = 0
  private tick = 0
  private readonly start: number

  constructor(private readonly options: FakeProducerOptions) {
    this.producerId = options.producerId ?? 'fake-producer'
    this.start = (options.start ?? new Date('2026-01-01T00:00:00.000Z')).getTime()
  }

  private next(
    partial: Omit<TraceEventInput, 'schema' | 'eventId' | 'producerSeq' | 'sourceTime'>,
  ): TraceEventInput {
    const n = this.seq++
    return {
      schema: 1,
      eventId: `${this.producerId}-${n}`,
      producerSeq: n,
      sourceTime: new Date(this.start + this.tick++ * 1000).toISOString(),
      sessionId: this.options.sessionId,
      ...(this.options.parentSessionId ? { parentSessionId: this.options.parentSessionId } : {}),
      ...(this.options.agentId ? { agentId: this.options.agentId } : {}),
      ...partial,
    }
  }

  /** before/after pair for one tool call; omit `after` to leave the call incomplete. */
  toolCall(
    callId: string,
    tool: string,
    target: string,
    outcome: 'completed' | 'failed' | 'denied' | 'incomplete',
    extra: { exitCode?: number | null; ruleId?: string } = {},
  ): TraceEventInput[] {
    const requested = this.next({
      category: 'tool',
      status: 'started',
      callId,
      tool,
      target,
      summary: `${tool} requested`,
    })
    const decision = this.next({
      category: 'policy',
      status: outcome === 'denied' ? 'denied' : 'allowed',
      callId,
      tool,
      target,
      ruleId: extra.ruleId ?? (outcome === 'denied' ? 'PATH-DENIED' : 'ALLOW'),
      parentEventId: requested.eventId,
      summary: outcome === 'denied' ? `${tool} denied` : `${tool} allowed`,
    })
    if (outcome === 'denied' || outcome === 'incomplete') return [requested, decision]
    const done = this.next({
      category: tool === 'bash' ? 'command' : 'tool',
      status: outcome,
      callId,
      tool,
      target,
      exitCode: extra.exitCode ?? null,
      parentEventId: requested.eventId,
      summary: `${tool} ${outcome}`,
    })
    return [requested, decision, done]
  }

  /** A small governed run: read, a passing edit, a denied edit, a failing then passing test command. */
  scenario(): TraceEventInput[] {
    return [
      this.next({ category: 'session', status: 'started', summary: 'session created' }),
      ...this.toolCall('call-1', 'read', 'src/cart.ts', 'completed'),
      ...this.toolCall('call-2', 'edit', 'tests/generated/cart.spec.ts', 'completed'),
      ...this.toolCall('call-3', 'edit', 'src/cart.ts', 'denied', { ruleId: 'PATH-DENIED' }),
      ...this.toolCall('call-4', 'bash', 'npm test', 'completed', { exitCode: 1 }),
      ...this.toolCall('call-5', 'bash', 'npm test', 'completed', { exitCode: 0 }),
      ...this.toolCall('call-6', 'bash', 'npm run lint', 'incomplete'),
    ]
  }

  batch(events: TraceEventInput[]): TraceBatch {
    return { schema: 1, producerId: this.producerId, events }
  }

  /** Signs and posts a batch the way the plugin does. */
  async deliver(
    towerUrl: string,
    bindingId: string,
    secret: string,
    batch: TraceBatch,
    path = '/api/plugin/events',
  ): Promise<Response> {
    const body = JSON.stringify(batch)
    const timestamp = String(Date.now())
    return fetch(towerUrl + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ct-binding': bindingId,
        'x-ct-timestamp': timestamp,
        'x-ct-signature': signPluginRequest(secret, timestamp, 'POST', path, body),
        'x-ct-request': randomUUID(),
      },
      body,
    })
  }
}
