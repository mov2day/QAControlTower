// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { FakeProducer } from './testing/fake-producer.js'
import { traceBatch, traceContentHash } from './trace-events.js'

describe('fake producer', () => {
  it('is deterministic and emits events that satisfy the contract', () => {
    const a = new FakeProducer({ sessionId: 'ses_1', agentId: 'executer' })
    const b = new FakeProducer({ sessionId: 'ses_1', agentId: 'executer' })
    const events = a.scenario()
    expect(events).toEqual(b.scenario())
    expect(traceBatch.safeParse(a.batch(events)).success).toBe(true)
    expect(new Set(events.map((e) => e.eventId)).size).toBe(events.length)
  })

  it('leaves an incomplete call without a completion event and a denial without one either', () => {
    const events = new FakeProducer({ sessionId: 's' }).scenario()
    const byCall = (call: string) => events.filter((e) => e.callId === call).map((e) => e.status)
    expect(byCall('call-6')).toEqual(['started', 'allowed'])
    expect(byCall('call-3')).toEqual(['started', 'denied'])
    expect(byCall('call-4')).toEqual(['started', 'allowed', 'completed'])
    expect(events.find((e) => e.callId === 'call-4' && e.status === 'completed')?.exitCode).toBe(1)
  })

  it('hashes content so a retry matches and an altered event does not', () => {
    const [event] = new FakeProducer({ sessionId: 's' }).scenario()
    expect(traceContentHash(event)).toBe(traceContentHash({ ...event }))
    expect(traceContentHash(event)).not.toBe(traceContentHash({ ...event, summary: 'changed' }))
  })

  it('rejects malformed events', () => {
    const producer = new FakeProducer({ sessionId: 's' })
    const [event] = producer.scenario()
    expect(traceBatch.safeParse(producer.batch([{ ...event, eventId: 'bad id!' }])).success).toBe(false)
    expect(traceBatch.safeParse(producer.batch([])).success).toBe(false)
  })
})
