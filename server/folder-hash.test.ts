import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { discoverSkills } from './discovery.js'
import { hashFolder } from './folder-hash.js'

describe('folder hashing', () => {
  it('changes when a reference file changes, and not when nothing does', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fh-'))
    const skill = join(root, '.claude', 'skills', 'demo')
    await mkdir(join(skill, 'references'), { recursive: true })
    await writeFile(join(skill, 'SKILL.md'), '---\nname: demo\ndescription: d\n---\nSee references/a.md\n')
    await writeFile(join(skill, 'references', 'a.md'), 'one')
    const before = (await discoverSkills(root)).find((s) => s.id === 'demo')!.hash
    expect((await discoverSkills(root)).find((s) => s.id === 'demo')!.hash).toBe(before)
    await writeFile(join(skill, 'references', 'a.md'), 'two')
    expect((await discoverSkills(root)).find((s) => s.id === 'demo')!.hash).not.toBe(before)
    expect(await hashFolder(skill)).toMatch(/^[0-9a-f]{16}$/)
  })
})
