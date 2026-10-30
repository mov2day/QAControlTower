// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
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
  'policy.ts',
  'runtime/policy-file.ts',
  'runtime/registry.ts',
  'runtime/types.ts',
  'runtime/capabilities.ts',
  'runtime/decision.ts',
  'runtime/env.ts',
  'runtime/executor.ts',
  'runtime/launch.ts',
  'runtime/runtime-checks.ts',
  'runtime/versions.ts',
]

/**
 * A neutral module may not import an adapter or what only an adapter uses. `mcp.js` is the one known
 * exception: policy.ts reuses its reader helpers, which sit in a file that also runs `opencode debug config`.
 */
const RUNTIME_SPECIFIC =
  /opencode-(server|cli|compile)|\/deploy\.js|\/mcp\.js|runtime\/opencode\.js|from '\.\/opencode\.js'|claude-code\//
const ALLOWED: Record<string, RegExp> = { 'policy.ts': /\/mcp\.js/ }

function* sourceFiles(dir: URL): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir)
    if (entry.isDirectory()) yield* sourceFiles(path)
    else if (entry.name.endsWith('.ts') && !entry.name.includes('.test.')) yield path.pathname
  }
}

describe('runtime seam', () => {
  it.each(RUNTIME_NEUTRAL)('%s imports no runtime-specific module', (file) => {
    const allowed = ALLOWED[file]
    const offending = importsOf(read(file)).filter(
      (line) => RUNTIME_SPECIFIC.test(line) && !(allowed && allowed.test(line)),
    )
    expect(offending).toEqual([])
  })

  it('index.ts is the only module outside server/runtime that imports the adapters', () => {
    const root = new URL('../', import.meta.url)
    const importers = (pattern: RegExp) =>
      [...sourceFiles(root)]
        .filter((path) => !path.includes('/server/runtime/'))
        .filter((path) => importsOf(readFileSync(path, 'utf8')).some((line) => pattern.test(line)))
        .map((path) => path.split('/server/')[1])
    expect(importers(/runtime\/opencode\.js/)).toEqual(['index.ts'])
    expect(importers(/runtime\/claude-code\/adapter\.js/)).toEqual(['index.ts'])
  })

  it('index.ts uses opencode-server only to build the pool the OpenCode adapter wraps', () => {
    const uses = importsOf(read('index.ts')).filter((line) => /opencode-server/.test(line))
    expect(uses).toEqual(["import { InstancePool } from './opencode-server.js'"])
    expect(importsOf(read('index.ts')).filter((line) => /from '\.\/deploy\.js'/.test(line))).toEqual([])
  })
})
