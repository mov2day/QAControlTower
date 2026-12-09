// @vitest-environment node
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MEMORY_BEGIN, mergeMemoryBlock, seedProposals, syncMemoryFile } from './memory-files.js'
import type { MemoryEntry } from './repo-memory.js'

const entry = (content: string): MemoryEntry => ({
  id: 'm',
  bindingId: 'b',
  kind: 'note',
  content,
  sourceRunId: null,
  evidenceRef: null,
  status: 'approved',
  createdAt: '',
  expiresAt: null,
  decidedBy: null,
})

describe('memory files', () => {
  it("merges, replaces and removes the block without touching the person's text", () => {
    const added = mergeMemoryBlock('# Mine\n\nkeep this\n', 'one')!
    expect(added).toContain('keep this')
    expect(added).toContain('one')
    const replaced = mergeMemoryBlock(added, 'two')!
    expect(replaced).toContain('two')
    expect(replaced).not.toContain('one')
    expect(replaced.split(MEMORY_BEGIN)).toHaveLength(2)
    const removed = mergeMemoryBlock(replaced, null)!
    expect(removed).toContain('keep this')
    expect(removed).not.toContain('control-tower-memory')
    expect(() => mergeMemoryBlock(`${MEMORY_BEGIN}\nx`, 'y')).toThrow(/damaged/)
    expect(mergeMemoryBlock(null, null)).toBeNull()
  })

  it('writes CLAUDE.md for Claude Code and AGENTS.md otherwise, and is idempotent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ct-mem-'))
    const first = await syncMemoryFile(dir, 'claude-code', [entry('use fixtures')])
    expect(first).toMatchObject({ file: 'CLAUDE.md', changed: true })
    expect(await readFile(join(dir, 'CLAUDE.md'), 'utf8')).toContain('use fixtures')
    expect((await syncMemoryFile(dir, 'claude-code', [entry('use fixtures')])).changed).toBe(false)
    expect((await syncMemoryFile(dir, 'codex', [entry('x')])).file).toBe('AGENTS.md')
    expect((await syncMemoryFile(dir, 'claude-code', [])).changed).toBe(true)
    expect(await readFile(join(dir, 'CLAUDE.md'), 'utf8')).not.toContain('use fixtures')
  })

  it('seeds scripts and backticked bullets, ignoring its own block', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ct-seed-'))
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ scripts: { test: 'vitest run', dev: 'vite' } }),
    )
    await writeFile(join(dir, 'pnpm-lock.yaml'), '')
    await writeFile(
      join(dir, 'AGENTS.md'),
      `- Run \`pnpm test\` before committing\n- plain text bullet\n${MEMORY_BEGIN}\n- own \`block\` line here\n<!-- control-tower-memory:end -->\n`,
    )
    const seeds = await seedProposals(dir)
    expect(seeds.map((seed) => seed.content)).toEqual([
      '`pnpm run test` runs `vitest run`.',
      'Run `pnpm test` before committing',
    ])
  })
})
