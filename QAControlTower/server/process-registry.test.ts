import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isOpenCode, ProcessRegistry } from './process-registry.js'

const tempFile = () => join(mkdtempSync(join(tmpdir(), 'ct-registry-')), 'processes.json')

describe('ProcessRegistry', () => {
  it('never kills a recorded pid that now belongs to a non-OpenCode process', async () => {
    const file = tempFile()
    writeFileSync(
      file,
      JSON.stringify([{ pid: process.pid, port: 1, repositoryPath: 'x', startedAt: '' }]),
    )
    const reaped = await new ProcessRegistry(file).reapStale()
    expect(reaped).toEqual([])
    // Still alive: the test process itself was the recorded pid.
    expect(() => process.kill(process.pid, 0)).not.toThrow()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([])
  })

  it('ignores malformed entries and a missing file', async () => {
    const file = tempFile()
    expect(await new ProcessRegistry(file).reapStale()).toEqual([])
    writeFileSync(file, JSON.stringify([{ pid: -4, port: 1, repositoryPath: 'x', startedAt: '' }]))
    expect(await new ProcessRegistry(file).reapStale()).toEqual([])
  })

  it('persists added entries and drops removed ones', async () => {
    const file = tempFile()
    const registry = new ProcessRegistry(file)
    await registry.add({ pid: 111, port: 5000, repositoryPath: 'a', startedAt: '' })
    await registry.add({ pid: 222, port: 5001, repositoryPath: 'b', startedAt: '' })
    await registry.remove(111)
    expect(JSON.parse(readFileSync(file, 'utf8')).map((entry: { pid: number }) => entry.pid)).toEqual([222])
  })
})

describe('isOpenCode', () => {
  it('rejects the current node process', async () => {
    expect(await isOpenCode(process.pid)).toBe(false)
  })
})
