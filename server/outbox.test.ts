// @vitest-environment node
import { describe, expect, it } from 'vitest'
// @ts-expect-error — plain JS asset deployed verbatim into governed repositories.
import { Outbox, redactLine, redactValue } from './assets/control-tower/core.js'

const memoryIo = () => {
  let text: string | null = null
  return { read: () => text, write: (value: string) => void (text = value), peek: () => text }
}

type Send = (batch: { events: { eventId: string }[]; lostRanges?: unknown[] }) => Promise<unknown>

const make = (send: Send, overrides: Record<string, unknown> = {}) => {
  const io = memoryIo()
  let now = 1_700_000_000_000
  const clock = { now: () => now, advance: (ms: number) => void (now += ms) }
  const outbox = new Outbox({ io, send, now: clock.now, newId: () => 'p1', ...overrides })
  return { outbox, io, clock }
}

const acceptAll: Send = async (batch) => ({
  ok: true,
  receipts: batch.events.map((e) => ({ eventId: e.eventId, status: 'accepted' })),
})

describe('plugin outbox', () => {
  it('assigns stable ids and sequences and removes events only after acknowledgement', async () => {
    const sent: string[][] = []
    const { outbox } = make(async (batch) => {
      sent.push(batch.events.map((e) => e.eventId))
      return acceptAll(batch)
    })
    const a = outbox.enqueue({ category: 'tool', status: 'started', summary: 'read requested' })
    const b = outbox.enqueue({ category: 'tool', status: 'completed', summary: 'read completed' })
    expect([a, b]).toEqual(['plugin-p1-0', 'plugin-p1-1'])
    expect(await outbox.flush()).toBe('sent')
    expect(sent).toEqual([['plugin-p1-0', 'plugin-p1-1']])
    expect(outbox.health()).toMatchObject({ queued: 0, failures: 0 })
    expect(await outbox.flush()).toBe('idle')
  })

  it('keeps events through failures, backs off, then redelivers the same ids', async () => {
    let up = false
    const attempts: string[][] = []
    const { outbox, clock } = make(async (batch) => {
      attempts.push(batch.events.map((e) => e.eventId))
      return up ? acceptAll(batch) : { ok: false, permanent: false, error: 'ECONNREFUSED' }
    })
    outbox.enqueue({ category: 'tool', status: 'started', summary: 'x' })
    expect(await outbox.flush()).toBe('failed')
    expect(await outbox.flush()).toBe('backoff')
    expect(outbox.health()).toMatchObject({ queued: 1, failures: 1, lastError: 'ECONNREFUSED' })
    up = true
    clock.advance(60_000)
    expect(await outbox.flush()).toBe('sent')
    expect(attempts).toEqual([['plugin-p1-0'], ['plugin-p1-0']])
  })

  it('survives a restart: the queue, producer id and sequence are recovered from disk', async () => {
    const io = memoryIo()
    const first = new Outbox({
      io,
      send: async () => ({ ok: false, permanent: false, error: 'down' }),
      newId: () => 'p1',
    })
    first.enqueue({ category: 'tool', status: 'started', summary: 'one' })
    first.enqueue({ category: 'tool', status: 'started', summary: 'two' })

    const second = new Outbox({ io, send: acceptAll, newId: () => 'ignored' })
    expect(second.producerId).toBe('plugin-p1')
    expect(second.health().recovered).toBe(2)
    expect(second.enqueue({ category: 'tool', status: 'started', summary: 'three' })).toBe('plugin-p1-2')
    expect(await second.flush()).toBe('sent')
    expect(second.health().queued).toBe(0)
  })

  it('records a lost range when the cap forces events out and reports it with the next batch', async () => {
    let seen: unknown[] | undefined
    let up = false
    const { outbox } = make(
      async (batch) => {
        seen = batch.lostRanges
        return up ? acceptAll(batch) : { ok: false, permanent: false, error: 'down' }
      },
      { maxBytes: 900 },
    )
    for (let i = 0; i < 10; i++)
      outbox.enqueue({ category: 'tool', status: 'started', summary: `event number ${i} ${'x'.repeat(60)}` })
    expect(outbox.health().lostRanges).toBe(1)
    expect(outbox.health().queued).toBeLessThan(10)
    await outbox.flush()
    up = true
    outbox['nextAttemptAt'] = 0
    await outbox.flush()
    expect(seen).toEqual([expect.objectContaining({ from: 0, reason: expect.stringContaining('cap') })])
    expect(outbox.health().lostRanges).toBe(0)
  })

  it('drops a permanently rejected batch but keeps the gap visible', async () => {
    const { outbox } = make(async () => ({ ok: false, permanent: true, error: 'schema' }))
    outbox.enqueue({ category: 'tool', status: 'started', summary: 'x' })
    expect(await outbox.flush()).toBe('failed')
    expect(outbox.health()).toMatchObject({ queued: 0, lostRanges: 1, rejected: 1 })
  })

  it('persists redacted content only', () => {
    const { outbox, io } = make(acceptAll)
    outbox.enqueue({
      category: 'command',
      status: 'started',
      summary: 'run',
      target: 'TOKEN=abcdef123456 npm test',
      payload: { authorization: 'Bearer abcdefghijklmnop' },
    })
    expect(io.peek()).not.toContain('abcdef123456')
    expect(io.peek()).not.toContain('abcdefghijklmnop')
  })

  it('treats a conflict receipt as finished so the queue cannot jam', async () => {
    const { outbox } = make(async (batch) => ({
      ok: true,
      receipts: batch.events.map((e) => ({ eventId: e.eventId, status: 'conflict' })),
    }))
    outbox.enqueue({ category: 'tool', status: 'started', summary: 'x' })
    await outbox.flush()
    expect(outbox.health()).toMatchObject({ queued: 0, rejected: 1 })
  })
})

describe('redaction helpers', () => {
  it('redacts credential shapes and secret-named keys, preserving assignment names', () => {
    expect(redactLine('export DB_PASSWORD=hunter2hunter2').text).toBe('export DB_PASSWORD=[REDACTED]')
    expect(redactLine('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----').text).toBe(
      '[REDACTED]',
    )
    expect(redactValue({ a: { token: 'x', list: ['AKIAABCDEFGHIJKLMNOP'] } }).value).toEqual({
      a: { token: '[REDACTED]', list: ['[REDACTED]'] },
    })
    expect(redactLine('nothing to see').markers).toBe(0)
  })
})
