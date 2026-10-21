import { benchTrace } from '../server/trace-bench.js'

const runs = Number(process.env.BENCH_RUNS ?? 100)
const total = Number(process.env.BENCH_EVENTS ?? 100_000)
const biggest = Number(process.env.BENCH_BIGGEST ?? 10_000)
const perRun = Math.floor((total - biggest) / Math.max(1, runs - 1))
const result = await benchTrace({
  runs,
  eventsPerRun: perRun,
  biggestRun: biggest,
  file: process.env.BENCH_FILE,
})
console.log(JSON.stringify(result, null, 2))
const worst = Math.max(...result.queries.map((query) => query.p95))
console.log(`\nSlowest p95: ${worst} ms (target: under 500 ms for pages of at most 200 events)`)
process.exit(worst < 500 ? 0 : 1)
