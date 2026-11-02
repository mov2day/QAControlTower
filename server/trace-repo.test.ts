// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { TowerState } from '../src/types.js'
import { SessionLinks } from './session-links.js'
import { SqliteTowerStore } from './sqlite-store.js'
import { FakeProducer } from './testing/fake-producer.js'
import { TraceRepository } from './trace-repo.js'

const seed = (): TowerState => ({ bindings: [], runs: [], audit: [], settings: { repositoryRoots: [] } })

function setup() {
  const store = new SqliteTowerStore(':memory:', seed)
  const links = new SessionLinks(store.database)
  const repo = new TraceRepository(store.database, links)
  return { store, links, repo }
}

const linkRun = (links: SessionLinks, sessionId: string, bindingId = 'bnd_a', runId = 'run_1') =>
  links.link({
    sessionId,
    bindingId,
    runId,
    attemptId: 'att_1',
    stage: 'execute',
    agentId: 'executer',
    parentSessionId: null,
    source: 'tower',
  })

describe('trace ingestion', () => {
  it('correlates events to the run and attempt through the persisted session link', () => {
    const { repo, links } = setup()
    linkRun(links, 'ses_1')
    const producer = new FakeProducer({ sessionId: 'ses_1', agentId: 'executer' })
    const result = repo.ingest('bnd_a', producer.batch(producer.scenario()))
    expect(result.receipts.every((r) => r.status === 'accepted')).toBe(true)
    const page = repo.forRun('run_1', {}, 0, 200)
    expect(page.events.length).toBe(result.receipts.length)
    expect(page.events.every((e) => e.runId === 'run_1' && e.attemptId === 'att_1' && !e.unresolved)).toBe(
      true,
    )
  })

  it('treats a retried batch as duplicates and a changed event with the same id as a conflict', () => {
    const { repo, links } = setup()
    linkRun(links, 'ses_1')
    const producer = new FakeProducer({ sessionId: 'ses_1' })
    const batch = producer.batch(producer.scenario())
    const first = repo.ingest('bnd_a', batch)
    const again = repo.ingest('bnd_a', batch)
    expect(again.receipts.map((r) => r.status)).toEqual(batch.events.map(() => 'duplicate'))
    expect(again.receipts.map((r) => r.seq)).toEqual(first.receipts.map((r) => r.seq))
    expect(repo.countForRun('run_1')).toBe(batch.events.length)

    const changed = { ...batch, events: [{ ...batch.events[0], summary: 'different' }] }
    expect(repo.ingest('bnd_a', changed).receipts[0].status).toBe('conflict')
    expect(repo.countForRun('run_1')).toBe(batch.events.length)
  })

  it('accepts delayed and out-of-order events without duplicating or misattributing them', () => {
    const { repo, links } = setup()
    linkRun(links, 'ses_1')
    const producer = new FakeProducer({ sessionId: 'ses_1' })
    const events = producer.scenario()
    const late = events.slice(0, 3)
    const rest = events.slice(3)
    repo.ingest('bnd_a', producer.batch(rest.reverse()))
    repo.ingest('bnd_a', producer.batch(late))
    repo.ingest('bnd_a', producer.batch(late))
    expect(repo.countForRun('run_1')).toBe(events.length)
    expect(repo.coverage('run_1').producers[0].gaps).toEqual([])
  })

  it('rejects events whose session belongs to another binding and never leaks them', () => {
    const { repo, links } = setup()
    linkRun(links, 'ses_1', 'bnd_a')
    const producer = new FakeProducer({ sessionId: 'ses_1', producerId: 'evil' })
    const result = repo.ingest('bnd_b', producer.batch(producer.scenario()))
    expect(result.receipts.every((r) => r.status === 'rejected')).toBe(true)
    expect(result.crossBinding).toBe(result.receipts.length)
    expect(repo.countForRun('run_1')).toBe(0)
    expect(links.get('ses_1')?.bindingId).toBe('bnd_a')
  })

  it('refuses a producer id replayed by a different binding', () => {
    const { repo, links } = setup()
    linkRun(links, 'ses_1', 'bnd_a')
    const producer = new FakeProducer({ sessionId: 'ses_1', producerId: 'shared' })
    const batch = producer.batch(producer.scenario())
    repo.ingest('bnd_a', batch)
    expect(repo.ingest('bnd_b', batch).receipts[0]).toMatchObject({
      status: 'rejected',
      reason: 'cross-binding',
    })
  })

  it('keeps manual-session events unresolved until the Tower adopts the session', () => {
    const { repo, links } = setup()
    const producer = new FakeProducer({ sessionId: 'manual_1' })
    repo.ingest('bnd_a', producer.batch(producer.scenario()))
    expect(repo.unresolvedFor('bnd_a').length).toBeGreaterThan(0)
    expect(repo.countForRun('run_1')).toBe(0)

    links.link({
      sessionId: 'manual_1',
      bindingId: 'bnd_a',
      runId: 'run_1',
      attemptId: 'att_1',
      stage: 'execute',
      agentId: 'executer',
      parentSessionId: null,
      source: 'tower',
    })
    const adopted = repo.adopt('manual_1', 'bnd_a', 'run_1', 'att_1')
    expect(adopted).toBeGreaterThan(0)
    expect(repo.unresolvedFor('bnd_a')).toHaveLength(0)
    expect(repo.countForRun('run_1')).toBe(adopted)
    expect(repo.adopt('manual_1', 'bnd_other', 'run_9', null)).toBe(0)
  })

  it('attributes a delegated child session to its parent run', () => {
    const { repo, links } = setup()
    linkRun(links, 'ses_parent')
    const child = new FakeProducer({
      sessionId: 'ses_child',
      parentSessionId: 'ses_parent',
      producerId: 'child',
    })
    repo.ingest('bnd_a', child.batch(child.scenario().slice(0, 3)))
    expect(
      repo
        .forRun('run_1')
        .events.every((e) => e.sessionId === 'ses_child' && e.parentSessionId === 'ses_parent'),
    ).toBe(true)
  })
})

describe('redaction on capture', () => {
  it('never stores credentials in summary, target or payload', () => {
    const { repo, links } = setup()
    linkRun(links, 'ses_1')
    const producer = new FakeProducer({ sessionId: 'ses_1' })
    const [base] = producer.scenario()
    const secret = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
    repo.ingest(
      'bnd_a',
      producer.batch([
        {
          ...base,
          eventId: 'leaky-1',
          summary: `curl -H "Authorization: Bearer abcdefghijklmnop1234" with ${secret}`,
          target: 'API_TOKEN=supersecretvalue123 npm test',
          payload: {
            password: 'hunter2hunter2',
            nested: { note: `key ${secret}`, apiKey: 'abc' },
            ok: 'fine',
          },
        },
      ]),
    )
    const stored = repo.get('leaky-1')!
    const dump = JSON.stringify(stored)
    expect(dump).not.toContain(secret)
    expect(dump).not.toContain('abcdefghijklmnop1234')
    expect(dump).not.toContain('supersecretvalue123')
    expect(dump).not.toContain('hunter2')
    expect(stored.payload).toMatchObject({ password: '[REDACTED]', ok: 'fine' })
    expect(stored.redaction.applied).toBe(true)
    expect(stored.redaction.markers).toBeGreaterThanOrEqual(5)
  })

  it('replaces an oversized payload with a marker instead of storing it', () => {
    const { repo, links } = setup()
    linkRun(links, 'ses_1')
    const producer = new FakeProducer({ sessionId: 'ses_1' })
    const [base] = producer.scenario()
    repo.ingest(
      'bnd_a',
      producer.batch([
        {
          ...base,
          eventId: 'big',
          payload: Object.fromEntries(Array.from({ length: 90 }, (_, i) => [`k${i}`, 'x'.repeat(3900)])),
        },
      ]),
    )
    expect(repo.get('big')!.payload).toMatchObject({ truncated: true })
  })
})

describe('coverage and queries', () => {
  it('reports incomplete calls, producer gaps and declared losses distinctly', () => {
    const { repo, links } = setup()
    linkRun(links, 'ses_1')
    const producer = new FakeProducer({ sessionId: 'ses_1' })
    const events = producer.scenario()
    // Drop events 5-6 (a gap nobody declared) and 10 (a gap the producer declares lost).
    const delivered = events.filter((_, i) => ![5, 6, 10].includes(i))
    repo.ingest('bnd_a', {
      ...producer.batch(delivered),
      lostRanges: [{ from: 10, to: 10, reason: 'outbox cap reached' }],
    })
    const coverage = repo.coverage('run_1')
    expect(coverage.incompleteCalls.map((c) => c.callId)).toContain('call-6')
    expect(coverage.producers[0].gaps).toEqual([{ from: 5, to: 6 }])
    expect(coverage.producers[0].declaredLost).toEqual([{ from: 10, to: 10, reason: 'outbox cap reached' }])
    expect(coverage.caveats.length).toBeGreaterThan(0)
  })

  it('pages by cursor with filters, including attention-only', () => {
    const { repo, links } = setup()
    linkRun(links, 'ses_1')
    const producer = new FakeProducer({ sessionId: 'ses_1' })
    const events = producer.scenario()
    repo.ingest('bnd_a', producer.batch(events))
    const first = repo.forRun('run_1', {}, 0, 5)
    expect(first.events).toHaveLength(5)
    expect(first.hasMore).toBe(true)
    const second = repo.forRun('run_1', {}, first.nextAfter!, 5)
    expect(second.events[0].seq).toBeGreaterThan(first.events[4].seq)

    const attention = repo.forRun('run_1', { attention: true }, 0, 50).events
    expect(attention.map((e) => e.summary)).toEqual(['edit denied', 'bash completed'])
    expect(attention[1].exitCode).toBe(1)
    expect(repo.forRun('run_1', { tool: 'bash', category: 'command' }).events).toHaveLength(2)
    expect(repo.forRun('run_1', { text: 'cart.spec' }).events.length).toBeGreaterThan(0)
    expect(repo.forRun('run_1', { text: '%' }).events).toHaveLength(0)
  })

  it('stores Tower lifecycle events with their own sequence', () => {
    const { repo } = setup()
    repo.recordTower({
      category: 'run',
      status: 'started',
      summary: 'Run accepted',
      bindingId: 'bnd_a',
      runId: 'run_1',
    })
    repo.recordTower({
      category: 'stage',
      status: 'started',
      summary: 'Execute attempt 1',
      bindingId: 'bnd_a',
      runId: 'run_1',
      attemptId: 'att_1',
    })
    const events = repo.forRun('run_1').events
    expect(events.map((e) => [e.source, e.producerSeq])).toEqual([
      ['tower', 0],
      ['tower', 1],
    ])
  })

  it('correlates Tower-observed tool starts and completions in coverage', () => {
    const { repo } = setup()
    const call = {
      category: 'tool' as const,
      bindingId: 'bnd_a',
      runId: 'run_1',
      sessionId: 'ses_1',
      callId: 'codex_call',
      tool: 'mcp',
      target: 'docs/search',
    }
    repo.recordTower({ ...call, status: 'started', summary: 'mcp started' })
    expect(repo.coverage('run_1').incompleteCalls.map((entry) => entry.callId)).toContain('codex_call')
    repo.recordTower({ ...call, status: 'completed', summary: 'mcp completed' })
    expect(repo.coverage('run_1').incompleteCalls.map((entry) => entry.callId)).not.toContain('codex_call')
    expect(repo.forRun('run_1').events.map((event) => event.callId)).toEqual(['codex_call', 'codex_call'])
  })
})

describe('manual session usage', () => {
  const usageEvent = (n: number, sessionId: string, payload: Record<string, unknown>) => ({
    schema: 1 as const,
    eventId: `usage-${n}`,
    producerSeq: n,
    sourceTime: '2026-01-01T00:00:00.000Z',
    sessionId,
    category: 'usage' as const,
    status: 'info' as const,
    summary: 'tokens',
    payload,
  })

  it('sums reported tokens of sessions that belong to no Tower run, and leaves Tower runs out', () => {
    const { repo, links } = setup()
    linkRun(links, 'ses_run')
    const producer = new FakeProducer({ sessionId: 'ses_manual' })
    repo.ingest(
      'bnd_a',
      producer.batch([
        usageEvent(0, 'ses_manual', { input: 1000, output: 200, reasoning: 30, cost: 0.01 }),
        usageEvent(1, 'ses_manual', { input: 500, output: 100, cost: 0.005 }),
        usageEvent(2, 'ses_other', { input: 10, output: 5 }),
        usageEvent(3, 'ses_run', { input: 9_999, output: 9_999 }),
      ]),
    )
    expect(repo.manualUsageSince('2000-01-01T00:00:00Z')).toEqual({
      sessions: 2,
      messages: 3,
      tokens: 1845,
      cost: 0.015,
    })
    expect(repo.manualUsageSince('2999-01-01T00:00:00Z')).toMatchObject({ sessions: 0, tokens: 0 })
  })

  it('groups unattributed usage by configured runtime and does not guess missing bindings', () => {
    const { repo, store, links } = setup()
    const insert = store.database.prepare('INSERT INTO bindings (id, json) VALUES (?, ?)')
    insert.run('bnd_open', JSON.stringify({ id: 'bnd_open' }))
    insert.run('bnd_codex', JSON.stringify({ id: 'bnd_codex', runtime: 'codex' }))
    linkRun(links, 'ses_run', 'bnd_open')
    repo.ingest(
      'bnd_open',
      new FakeProducer({ producerId: 'p_open', sessionId: 'ses_same' }).batch([
        usageEvent(10, 'ses_same', { input: 10, output: 5 }),
        usageEvent(11, 'ses_run', { input: 900 }),
      ]),
    )
    repo.ingest(
      'bnd_codex',
      new FakeProducer({ producerId: 'p_codex', sessionId: 'ses_codex' }).batch([
        usageEvent(20, 'ses_codex', { input: 30, output: 5 }),
      ]),
    )
    repo.ingest(
      'missing',
      new FakeProducer({ producerId: 'p_missing', sessionId: 'ses_unknown' }).batch([
        usageEvent(30, 'ses_unknown', { input: 2 }),
      ]),
    )
    expect(repo.unattributedUsageByRuntime('2000-01-01T00:00:00Z')).toEqual([
      { runtime: 'codex', sessions: 1, messages: 1, tokens: 35, cost: 0 },
      { runtime: 'opencode', sessions: 1, messages: 1, tokens: 15, cost: 0 },
      { runtime: 'unknown', sessions: 1, messages: 1, tokens: 2, cost: 0 },
    ])
    expect(repo.unattributedUsageByRuntime('2999-01-01T00:00:00Z')).toEqual([])
  })
})
