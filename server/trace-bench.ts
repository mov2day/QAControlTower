import { createHash } from 'node:crypto'
import { SessionLinks } from './session-links.js'
import { SqliteTowerStore } from './sqlite-store.js'
import { TraceRepository } from './trace-repo.js'
import type { TraceEventInput } from './trace-events.js'
import type { TowerState } from '../src/types.js'

export interface BenchResult {
  runs: number
  eventsTotal: number
  eventsInBiggestRun: number
  ingestSeconds: number
  ingestEventsPerSecond: number
  queries: { name: string; samples: number; p50: number; p95: number; max: number }[]
}

const percentile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]

/**
 * Loads a synthetic but realistic trace (batched, signed-producer shaped) and times the queries the
 * Run Inspector makes. Used by the tests at small scale and by `pnpm bench:trace` at full scale.
 */
export async function benchTrace(options: {
  runs: number
  eventsPerRun: number
  biggestRun: number
  file?: string
  pageSize?: number
}): Promise<BenchResult> {
  const store = new SqliteTowerStore(options.file ?? ':memory:', (): TowerState => ({
    bindings: [],
    runs: [],
    audit: [],
    settings: { repositoryRoots: [] },
  }))
  await store.load()
  const links = new SessionLinks(store.database)
  const trace = new TraceRepository(store.database, links)
  const pageSize = Math.min(options.pageSize ?? 200, 200)
  const categories = ['tool', 'policy', 'command', 'stage', 'review'] as const
  const statuses = ['started', 'allowed', 'completed', 'completed', 'denied', 'failed'] as const

  const started = performance.now()
  let total = 0
  for (let r = 0; r < options.runs; r++) {
    const runId = `run_${r}`
    const sessionId = `ses_${r}`
    links.link({
      sessionId,
      bindingId: `bnd_${r % 5}`,
      runId,
      attemptId: `att_${r}_${r % 3}`,
      stage: 'execute',
      agentId: 'executer',
      parentSessionId: null,
      source: 'tower',
    })
    const count = r === 0 ? options.biggestRun : options.eventsPerRun
    for (let offset = 0; offset < count; offset += 200) {
      const events: TraceEventInput[] = []
      for (let i = offset; i < Math.min(count, offset + 200); i++) {
        events.push({
          schema: 1,
          eventId: `e-${r}-${i}`,
          producerSeq: i,
          sourceTime: new Date(1_700_000_000_000 + i * 50).toISOString(),
          sessionId,
          callId: `call-${r}-${Math.floor(i / 3)}`,
          category: categories[i % categories.length],
          status: statuses[i % statuses.length],
          tool: i % 2 ? 'bash' : 'read',
          target: `src/module-${i % 97}/file-${i % 31}.ts`,
          agentId: 'executer',
          exitCode: i % 11 === 0 ? 1 : null,
          summary: `event ${i} of run ${r}`,
          payload: { n: i, digest: createHash('sha1').update(String(i)).digest('hex') },
        })
      }
      trace.ingest(`bnd_${r % 5}`, { schema: 1, producerId: `p-${r}`, events })
      total += events.length
    }
  }
  const ingestSeconds = (performance.now() - started) / 1000

  const time = (name: string, samples: number, run: (i: number) => void) => {
    const times: number[] = []
    for (let i = 0; i < samples; i++) {
      const t = performance.now()
      run(i)
      times.push(performance.now() - t)
    }
    times.sort((a, b) => a - b)
    return {
      name,
      samples,
      p50: +percentile(times, 50).toFixed(2),
      p95: +percentile(times, 95).toFixed(2),
      max: +times[times.length - 1].toFixed(2),
    }
  }

  const queries = [
    time('first page, biggest run', 40, () => trace.forRun('run_0', {}, 0, pageSize)),
    time('deep page (after 80%), biggest run', 40, (i) =>
      trace.forRun('run_0', {}, Math.floor(total * 0.0) + Math.floor(options.biggestRun * 0.8) + i, pageSize),
    ),
    time('attention only, biggest run', 40, () => trace.forRun('run_0', { attention: true }, 0, pageSize)),
    time('filter category+status, biggest run', 40, () =>
      trace.forRun('run_0', { category: 'command', status: 'completed' }, 0, pageSize),
    ),
    time('text search, biggest run', 40, () => trace.forRun('run_0', { text: 'module-42' }, 0, pageSize)),
    time('attempt filter, biggest run', 40, () =>
      trace.forRun('run_0', { attemptId: 'att_0_0' }, 0, pageSize),
    ),
    time('coverage, biggest run', 10, () => trace.coverage('run_0')),
    time('typical run page', 40, (i) =>
      trace.forRun(`run_${1 + (i % Math.max(1, options.runs - 1))}`, {}, 0, pageSize),
    ),
  ]
  store.close()
  return {
    runs: options.runs,
    eventsTotal: total,
    eventsInBiggestRun: options.biggestRun,
    ingestSeconds: +ingestSeconds.toFixed(2),
    ingestEventsPerSecond: Math.round(total / ingestSeconds),
    queries,
  }
}
