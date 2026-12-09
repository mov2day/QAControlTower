import { createHmac } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import type { AuditEvent, NotifyEvent, TowerState, Webhook } from '../src/types.js'
import type { StateStore } from './store.js'

/** Maps an audit event to the notification category it belongs to, if any. */
export function classifyAudit(event: AuditEvent): NotifyEvent | null {
  if (event.ruleId === 'ORG-DENY' || event.ruleId === 'ORG-DENY-LIFTED') return 'emergency'
  if (event.kind === 'alert') return 'security.alert'
  if (event.kind === 'budget') return 'budget'
  if (event.ruleId === 'POLICY-TAMPERED') return 'security.alert'
  if (
    event.kind === 'revocation' &&
    (event.ruleId === 'BINDING-REVOKED' || event.ruleId === 'SKILL-REVOKED')
  ) {
    return 'revocation'
  }
  if (event.kind === 'review' && /awaiting human review|Escalated for human review/.test(event.title)) {
    return 'review.needed'
  }
  if (event.ruleId === 'REINSTATE-REQUESTED') return 'review.needed'
  if (/^Run (passed|failed|cancelled)$/.test(event.title)) return 'run.finished'
  return null
}

export interface Notification {
  event: NotifyEvent
  at: string
  title: string
  detail: string
  runId: string | null
  bindingId: string | null
  ruleId: string | null
  actor?: string
}

export const toNotification = (event: NotifyEvent, audit: AuditEvent): Notification => ({
  event,
  at: audit.at,
  title: audit.title,
  detail: audit.detail,
  runId: audit.runId,
  bindingId: audit.bindingId,
  ruleId: audit.ruleId,
  actor: audit.actor,
})

const SLACK_TRIM = 2800

/** Slack incoming webhooks take {text} with mrkdwn. */
export function slackBody(notification: Notification, towerUrl?: string): { text: string } {
  const lines = [`*Control Tower* · ${notification.title}`]
  if (notification.detail) lines.push(notification.detail.slice(0, SLACK_TRIM))
  const meta = [notification.event, notification.runId, notification.ruleId].filter(Boolean).join(' · ')
  lines.push(`_${meta}${notification.actor ? ` · ${notification.actor}` : ''}_`)
  if (towerUrl) lines.push(towerUrl)
  return { text: lines.join('\n') }
}

export const signBody = (secret: string, body: string) =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`

/** Loopback, private, link-local (cloud metadata), CGNAT and other non-public addresses. */
export function isPrivateAddress(address: string): boolean {
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    )
  }
  const v6 = address.toLowerCase()
  if (v6.startsWith('::ffff:')) return isPrivateAddress(v6.slice(7))
  return v6 === '::' || v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80')
}

export interface DeliveryOptions {
  allowPrivate?: boolean
  fetchImpl?: typeof fetch
  timeoutMs?: number
  retries?: number
  towerUrl?: string
  /** Resolves a host to addresses; injectable so tests need no DNS. */
  resolve?: (host: string) => Promise<string[]>
  sleep?: (ms: number) => Promise<void>
}

export interface DeliveryResult {
  ok: boolean
  status?: number
  error?: string
}

const defaultResolve = async (host: string) =>
  (await lookup(host, { all: true })).map((entry) => entry.address)

/** Rejects non-http(s) URLs and, unless allowed, hosts that resolve to non-public addresses. */
export async function checkWebhookUrl(raw: string, options: DeliveryOptions = {}): Promise<string | null> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'That is not a valid URL.'
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'Only http and https URLs are allowed.'
  if (url.username || url.password)
    return 'Put credentials in the URL path or a secret, not as user:password.'
  if (options.allowPrivate) return null
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(host) ? [host] : await (options.resolve ?? defaultResolve)(host).catch(() => [])
  if (addresses.length === 0) return 'The host does not resolve.'
  if (addresses.some(isPrivateAddress)) return 'The host resolves to a private or internal address.'
  return null
}

/** One delivery with a few retries; never throws, because a down chat server must not affect a run. */
export async function deliver(
  hook: Webhook,
  notification: Notification,
  options: DeliveryOptions = {},
): Promise<DeliveryResult> {
  const problem = await checkWebhookUrl(hook.url, options)
  if (problem) return { ok: false, error: problem }

  const body = JSON.stringify(
    hook.format === 'slack' ? slackBody(notification, options.towerUrl) : notification,
  )
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (hook.secret && hook.format === 'json') headers['x-ct-signature'] = signBody(hook.secret, body)

  const send = options.fetchImpl ?? fetch
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))
  const attempts = (options.retries ?? 2) + 1
  let last: DeliveryResult = { ok: false, error: 'not attempted' }
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await send(hook.url, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
      })
      if (response.ok) return { ok: true, status: response.status }
      last = { ok: false, status: response.status, error: `HTTP ${response.status}` }
      // A 4xx will not improve by retrying (bad URL, revoked hook); a 5xx or 429 might.
      if (response.status < 500 && response.status !== 429) return last
    } catch (error) {
      last = { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (attempt < attempts - 1) await sleep(500 * 2 ** attempt)
  }
  return last
}

/** The webhook with its URL and secret hidden, for lists: Slack URLs are bearer secrets. */
export const redactHook = (hook: Webhook) => {
  let host = ''
  try {
    host = new URL(hook.url).host
  } catch {
    host = '(invalid)'
  }
  return {
    id: hook.id,
    format: hook.format,
    events: hook.events,
    host,
    hasSecret: Boolean(hook.secret),
    createdAt: hook.createdAt,
    createdBy: hook.createdBy,
  }
}

/**
 * Wraps a state store and reports every audit event that a mutation added, so notifications
 * follow what the audit log records instead of being wired into each code path.
 */
export class NotifyingStore<T extends TowerState> implements StateStore<T> {
  constructor(
    private readonly inner: StateStore<T>,
    private readonly onNew: (events: AuditEvent[], hooks: Webhook[]) => void,
  ) {}

  load() {
    return this.inner.load()
  }

  get() {
    return this.inner.get()
  }

  read<R>(selector: (state: Readonly<T>) => R): R {
    return this.inner.read(selector)
  }

  health() {
    return this.inner.health()
  }

  update<R>(mutator: (state: T) => R): Promise<R> {
    return this.notifying((wrapped) => this.inner.update(wrapped), mutator)
  }

  commit<R>(mutator: (state: T) => R, alongside?: () => void): Promise<R> {
    return this.notifying((wrapped) => this.inner.commit(wrapped, alongside), mutator)
  }

  private async notifying<R>(
    run: (wrapped: (state: T) => R) => Promise<R>,
    mutator: (state: T) => R,
  ): Promise<R> {
    let added: AuditEvent[] = []
    let hooks: Webhook[] = []
    const result = await run((state) => {
      const before = new Set(state.audit.map((event) => event.id))
      const value = mutator(state)
      added = state.audit.filter((event) => !before.has(event.id)).reverse()
      hooks = structuredClone(state.settings.webhooks ?? [])
      return value
    })
    if (added.length > 0 && hooks.length > 0) {
      try {
        this.onNew(added, hooks)
      } catch (error) {
        console.error('[notify] could not queue notifications:', error)
      }
    }
    return result
  }
}
