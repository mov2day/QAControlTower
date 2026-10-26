// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { AuditEvent, TowerState, Webhook } from '../src/types.js'
import { appendAudit } from './audit.js'
import {
  NotifyingStore,
  checkWebhookUrl,
  classifyAudit,
  deliver,
  isPrivateAddress,
  redactHook,
  signBody,
  slackBody,
  toNotification,
} from './notify.js'
import { SqliteTowerStore } from './sqlite-store.js'

const audit = (overrides: Partial<AuditEvent>): AuditEvent => ({
  id: 'e',
  at: '2026-01-01T00:00:00Z',
  kind: 'system',
  title: 't',
  detail: 'd',
  bindingId: 'b',
  runId: 'r',
  stage: null,
  policyVersion: 1,
  ruleId: null,
  ...overrides,
})

const hook = (overrides: Partial<Webhook> = {}): Webhook => ({
  id: 'wh_1',
  url: 'https://hooks.example.com/services/T000/B000/secret-token',
  format: 'json',
  events: [],
  createdAt: '',
  createdBy: 'admin',
  ...overrides,
})

const note = toNotification(
  'review.needed',
  audit({ title: 'Plan awaiting human review', detail: 'Approve it', ruleId: 'X' }),
)

describe('classifyAudit', () => {
  it('recognises the moments a human needs to hear about', () => {
    const c = (overrides: Partial<AuditEvent>) => classifyAudit(audit(overrides))
    expect(c({ kind: 'review', title: 'Plan awaiting human review' })).toBe('review.needed')
    expect(c({ kind: 'review', title: 'Escalated for human review: assertion changed' })).toBe(
      'review.needed',
    )
    expect(c({ ruleId: 'REINSTATE-REQUESTED' })).toBe('review.needed')
    expect(c({ title: 'Run passed' })).toBe('run.finished')
    expect(c({ title: 'Run cancelled', kind: 'revocation' })).toBe('run.finished')
    expect(c({ kind: 'revocation', ruleId: 'ORG-DENY' })).toBe('emergency')
    expect(c({ ruleId: 'ORG-DENY-LIFTED', kind: 'approval' })).toBe('emergency')
    expect(c({ kind: 'revocation', ruleId: 'BINDING-REVOKED' })).toBe('revocation')
    expect(c({ kind: 'revocation', ruleId: 'SKILL-REVOKED' })).toBe('revocation')
    expect(c({ kind: 'alert', title: 'Possible prompt injection via webfetch' })).toBe('security.alert')
    expect(c({ kind: 'alert', ruleId: 'POLICY-TAMPERED' })).toBe('security.alert')
    expect(c({ kind: 'budget', title: 'Token budget 80% used' })).toBe('budget')
    expect(c({ kind: 'budget', title: 'Token budget reached' })).toBe('budget')
  })

  it('does not announce a token summary or a scope choice', () => {
    expect(classifyAudit(audit({ kind: 'usage', title: 'Run usage: 2200 tokens' }))).toBeNull()
    expect(classifyAudit(audit({ kind: 'scope', title: 'Stages selected: research' }))).toBeNull()
  })

  it('stays quiet about routine events', () => {
    for (const overrides of [
      { title: 'Plan completed' },
      { kind: 'deny' as const, title: 'edit denied' },
      { kind: 'deploy' as const, title: 'Policy v2 published' },
      { title: 'Run accepted' },
    ]) {
      expect(classifyAudit(audit(overrides))).toBeNull()
    }
  })
})

describe('formatting and signing', () => {
  it('writes a Slack message with the title, detail and context', () => {
    const body = slackBody(note, 'https://tower.example.com')
    expect(body.text).toContain('*Control Tower* · Plan awaiting human review')
    expect(body.text).toContain('Approve it')
    expect(body.text).toContain('review.needed · r · X')
    expect(body.text).toContain('https://tower.example.com')
  })

  it('signs the body so a receiver can verify the sender', () => {
    expect(signBody('s3cret-value', '{"a":1}')).toMatch(/^sha256=[0-9a-f]{64}$/)
    expect(signBody('s3cret-value', '{"a":1}')).not.toBe(signBody('other-secret!', '{"a":1}'))
  })

  it('hides the URL path (a Slack token) and the secret from listings', () => {
    const redacted = redactHook(hook({ secret: 'shh-shh-shh' }))
    expect(JSON.stringify(redacted)).not.toContain('secret-token')
    expect(JSON.stringify(redacted)).not.toContain('shh-shh-shh')
    expect(redacted).toMatchObject({ host: 'hooks.example.com', hasSecret: true })
  })
})

describe('destination safety', () => {
  it('classifies internal addresses', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      'fe80::1',
      'fd00::1',
      '::ffff:10.0.0.1',
    ]) {
      expect(isPrivateAddress(address), address).toBe(true)
    }
    for (const address of ['8.8.8.8', '104.18.0.1', '2606:4700::1111'])
      expect(isPrivateAddress(address), address).toBe(false)
  })

  it('refuses bad schemes, embedded credentials and hosts that resolve to internal addresses', async () => {
    const resolve = async (host: string) =>
      host === 'internal.example.com' ? ['10.0.0.5'] : ['93.184.216.34']
    expect(await checkWebhookUrl('ftp://x.com/', { resolve })).toMatch(/http/)
    expect(await checkWebhookUrl('not a url', { resolve })).toMatch(/valid URL/)
    expect(await checkWebhookUrl('https://u:p@x.com/', { resolve })).toMatch(/credentials/)
    expect(await checkWebhookUrl('https://internal.example.com/hook', { resolve })).toMatch(/private/)
    expect(await checkWebhookUrl('http://169.254.169.254/latest/meta-data', { resolve })).toMatch(/private/)
    expect(await checkWebhookUrl('http://[::1]:8080/', { resolve })).toMatch(/private/)
    expect(await checkWebhookUrl('https://hooks.slack.com/services/x', { resolve })).toBeNull()
    expect(await checkWebhookUrl('http://127.0.0.1:9/', { allowPrivate: true })).toBeNull()
  })
})

describe('deliver', () => {
  const resolve = async () => ['93.184.216.34']
  const sleep = async () => undefined
  const options = (fetchImpl: typeof fetch) => ({ fetchImpl, resolve, sleep })

  it('posts the structured event and signs it when there is a secret', async () => {
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }))
    const result = await deliver(hook({ secret: 'shared-secret' }), note, options(fetchImpl as never))
    expect(result).toEqual({ ok: true, status: 200 })
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(String(init.body))).toMatchObject({
      event: 'review.needed',
      title: 'Plan awaiting human review',
    })
    expect((init.headers as Record<string, string>)['x-ct-signature']).toBe(
      signBody('shared-secret', String(init.body)),
    )
    expect(init.redirect).toBe('manual')
  })

  it('sends Slack hooks as {text} without a signature header', async () => {
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }))
    await deliver(hook({ format: 'slack', secret: 'ignored-here' }), note, options(fetchImpl as never))
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(Object.keys(JSON.parse(String(init.body)))).toEqual(['text'])
    expect((init.headers as Record<string, string>)['x-ct-signature']).toBeUndefined()
  })

  it('retries a server error, then succeeds', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response('', { status: 200 }))
    expect(await deliver(hook(), note, options(fetchImpl as never))).toMatchObject({ ok: true })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('does not retry a client error', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 404 }))
    expect(await deliver(hook(), note, options(fetchImpl as never))).toEqual({
      ok: false,
      status: 404,
      error: 'HTTP 404',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('gives up after the retries and reports the network error without throwing', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED')
    })
    const result = await deliver(hook(), note, options(fetchImpl as never))
    expect(result).toEqual({ ok: false, error: 'connect ECONNREFUSED' })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('never calls out to an internal address', async () => {
    const fetchImpl = vi.fn()
    const result = await deliver(hook({ url: 'http://169.254.169.254/' }), note, {
      fetchImpl: fetchImpl as never,
    })
    expect(result.ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('NotifyingStore', () => {
  const makeStore = (onNew: (events: AuditEvent[], hooks: Webhook[]) => void) => {
    const inner = new SqliteTowerStore(':memory:', () => ({
      bindings: [],
      runs: [],
      audit: [],
      settings: { repositoryRoots: [], webhooks: [hook()] },
    }))
    return new NotifyingStore(inner, onNew)
  }
  const add = (state: TowerState, title: string) =>
    appendAudit(state, {
      kind: 'system',
      title,
      detail: '',
      bindingId: null,
      runId: null,
      stage: null,
      policyVersion: null,
      ruleId: null,
    })

  it('reports exactly the audit events a mutation added, oldest first, with the current hooks', async () => {
    const seen: string[][] = []
    const store = makeStore((events, hooks) =>
      seen.push([...events.map((e) => e.title), String(hooks.length)]),
    )
    await store.update((state) => {
      add(state, 'one')
      add(state, 'two')
    })
    await store.update((state) => add(state, 'three'))
    await store.update(() => undefined)
    expect(seen).toEqual([
      ['one', 'two', '1'],
      ['three', '1'],
    ])
  })

  it('does not report when no webhook is configured, and a failing listener cannot break an update', async () => {
    const quiet = vi.fn()
    const inner = new SqliteTowerStore(':memory:', () => ({
      bindings: [],
      runs: [],
      audit: [],
      settings: { repositoryRoots: [] },
    }))
    await new NotifyingStore(inner, quiet).update((state) => add(state, 'x'))
    expect(quiet).not.toHaveBeenCalled()

    const store = makeStore(() => {
      throw new Error('listener broke')
    })
    await expect(store.update((state) => add(state, 'y'))).resolves.toMatchObject({ title: 'y' })
  })
})
