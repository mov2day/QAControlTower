// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listDirectory, safeDirectory, trackedFiles } from './repo-files.js'

const FILES = ['README.md', 'src/a.js', 'src/b.js', 'src/cart/c.js', 'src/cart/deep/d.js', 'tests/t.js']

describe('listDirectory', () => {
  it('lists immediate folders with their file counts and the files at that level', () => {
    expect(listDirectory(FILES, '')).toEqual({
      dir: '',
      dirs: [
        { name: 'src', path: 'src', files: 4 },
        { name: 'tests', path: 'tests', files: 1 },
      ],
      files: ['README.md'],
      truncated: false,
    })
    const src = listDirectory(FILES, 'src')
    expect(src.dirs).toEqual([{ name: 'cart', path: 'src/cart', files: 2 }])
    expect(src.files).toEqual(['a.js', 'b.js'])
  })

  it('does not confuse a folder with another that shares its prefix', () => {
    expect(listDirectory(['src2/x.js', 'src/y.js'], 'src').files).toEqual(['y.js'])
  })

  it('caps the files it returns and says so', () => {
    const many = Array.from({ length: 5 }, (_, i) => `f${i}.js`)
    const listing = listDirectory(many, '', 3)
    expect(listing.files).toHaveLength(3)
    expect(listing.truncated).toBe(true)
  })
})

describe('safeDirectory', () => {
  it('accepts relative folders and rejects anything that could leave the repository', () => {
    expect(safeDirectory('src/cart/')).toBe('src/cart')
    expect(safeDirectory('./src')).toBe('src')
    expect(safeDirectory('')).toBe('')
    expect(safeDirectory('../etc')).toBeNull()
    expect(safeDirectory('src/../../x')).toBeNull()
    expect(safeDirectory('a\\b')).toBeNull()
  })
})

describe('trackedFiles', () => {
  it('lists tracked and untracked-but-not-ignored files, honouring .gitignore', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'ct-files-'))
    execFileSync('git', ['init', '-q'], { cwd: repo })
    mkdirSync(join(repo, 'src'))
    writeFileSync(join(repo, 'src', 'a.js'), '')
    writeFileSync(join(repo, 'new file.js'), '')
    writeFileSync(join(repo, '.gitignore'), 'ignored.log\n')
    writeFileSync(join(repo, 'ignored.log'), '')
    const files = await trackedFiles(repo)
    expect(files).toEqual(expect.arrayContaining(['src/a.js', 'new file.js', '.gitignore']))
    expect(files).not.toContain('ignored.log')
  })

  it('returns null when the folder is not a repository, rather than throwing', async () => {
    expect(await trackedFiles(mkdtempSync(join(tmpdir(), 'ct-notgit-')))).toBeNull()
  })
})
