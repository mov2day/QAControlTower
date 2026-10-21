// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { benchTrace } from './trace-bench.js'

describe('trace query performance', () => {
  it('keeps filtered pages well under the 500 ms target at 20,000 events (full scale: pnpm bench:trace)', async () => {
    const result = await benchTrace({ runs: 21, eventsPerRun: 500, biggestRun: 10_000 })
    expect(result.eventsTotal).toBe(20_000)
    for (const query of result.queries) expect(query.p95, `${query.name} p95`).toBeLessThan(500)
  }, 60_000)
})
