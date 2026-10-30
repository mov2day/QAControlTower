// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { gitTracker } from './baseline.js'

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function repository(): string {
  const root = mkdtempSync(join(tmpdir(), 'ct-baseline-test-'))
  folders.push(root)
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } })
  git('init', '-q')
  git('config', 'user.email', 't@example.com')
  git('config', 'user.name', 'T')
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src/a.ts'), 'one\n')
  writeFileSync(join(root, 'gone.txt'), 'bye\n')
  writeFileSync(join(root, '.gitignore'), 'out/\n')
  git('add', '-A')
  git('commit', '-qm', 'base')
  return root
}

const status = (root: string) => execFileSync('git', ['status', '--porcelain'], { cwd: root }).toString()

describe('gitTracker', () => {
  it('reports edits, new files and deletions with status and patch', async () => {
    const root = repository()
    writeFileSync(join(root, 'dirty.txt'), 'there before the stage\n')
    const tracker = gitTracker()
    await tracker.begin(root, 's1')
    writeFileSync(join(root, 'src/a.ts'), 'one\ntwo\n')
    writeFileSync(join(root, 'src/new.ts'), 'fresh\n')
    unlinkSync(join(root, 'gone.txt'))
    mkdirSync(join(root, 'out'))
    writeFileSync(join(root, 'out/build.js'), 'ignored\n')
    const changes = await tracker.changes(root, 's1')
    expect(changes.map((c) => [c.file, c.status])).toEqual([
      ['gone.txt', 'deleted'],
      ['src/a.ts', 'modified'],
      ['src/new.ts', 'added'],
    ])
    expect(changes.find((c) => c.file === 'src/a.ts')?.patch).toContain('+two')
  })

  it("leaves the person's index and working tree as they were", async () => {
    const root = repository()
    writeFileSync(join(root, 'src/a.ts'), 'changed by the person\n')
    const before = status(root)
    const tracker = gitTracker()
    await tracker.begin(root, 's1')
    await tracker.changes(root, 's1')
    expect(status(root)).toBe(before)
  })

  it('reports nothing for a folder that is not a repository, or a session that never began', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'ct-plain-'))
    folders.push(plain)
    const tracker = gitTracker()
    await tracker.begin(plain, 's1')
    writeFileSync(join(plain, 'a.txt'), 'x')
    expect(await tracker.changes(plain, 's1')).toEqual([])
    expect(await tracker.changes(repository(), 'never')).toEqual([])
  })
})
