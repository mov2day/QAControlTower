// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * The runtime seam stays a seam: code that runs stages, reviews them, or accounts for what they cost must
 * not reach for a runtime's own modules. Adding a second runtime then means adding an adapter, not editing
 * these files.
 */
const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const importsOf = (source: string) =>
  source.split('\n').filter((line) => /^\s*(import|export) .* from /.test(line))

const RUNTIME_NEUTRAL = [
  'orchestrator.ts',
  'stage-review.ts',
  'metrics.ts',
  'ledger.ts',
  'usage.ts',
  'evidence.ts',
  'export-v2.ts',
  'run-logic.ts',
  'auto-review.ts',
  'context-budget.ts',
]

describe('runtime seam', () => {
  it.each(RUNTIME_NEUTRAL)('%s imports no runtime-specific module', (file) => {
    const offending = importsOf(read(file)).filter((line) =>
      /opencode-(server|cli)|from '\.\/deploy\.js'|from '\.\/mcp\.js'|from '\.\/runtime\/opencode\.js'/.test(
        line,
      ),
    )
    expect(offending).toEqual([])
  })

  it('index.ts uses opencode-server only to build the pool the OpenCode adapter wraps', () => {
    const uses = importsOf(read('index.ts')).filter((line) => /opencode-server/.test(line))
    expect(uses).toEqual(["import { InstancePool } from './opencode-server.js'"])
    expect(importsOf(read('index.ts')).filter((line) => /from '\.\/deploy\.js'/.test(line))).toEqual([])
  })
})
