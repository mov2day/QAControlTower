import { execFile } from 'node:child_process'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { ChangedFile } from '../types.js'

/**
 * Which files a stage changed, from git rather than from the model's tool calls, so side effects of commands
 * count too (adapters-scoping.md §11.1 item 4). At session start the working tree is written to a git tree
 * object through a temporary index; at collect time again; the two trees are diffed. The person's index, refs
 * and files are never touched. Files matched by `.gitignore` are not seen.
 */

export interface ChangeTracker {
  begin(root: string, key: string): Promise<void>
  /** Never throws: a folder that is not a repository, or a session that never began, has no changes. */
  changes(root: string, key: string): Promise<ChangedFile[]>
}

const run = promisify(execFile)

const STATUS: Record<string, string> = { A: 'added', M: 'modified', D: 'deleted', T: 'modified' }

async function git(root: string, args: string[], index?: string): Promise<string> {
  const env: Record<string, string> = { GIT_OPTIONAL_LOCKS: '0' }
  if (process.env.PATH) env.PATH = process.env.PATH
  if (process.env.HOME) env.HOME = process.env.HOME
  if (index) env.GIT_INDEX_FILE = index
  const { stdout } = await run('git', args, { cwd: root, env, maxBuffer: 64 * 1024 * 1024 })
  return stdout
}

/** The working tree under `root`, as git would commit it now, without touching the real index. */
export async function snapshotTree(root: string): Promise<string | null> {
  let scratch: string | null = null
  try {
    const realIndex = (await git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).trim()
    scratch = await mkdtemp(join(tmpdir(), 'ct-baseline-'))
    const index = join(scratch, 'index')
    // Starting from a copy keeps git's stat cache, so unchanged files are not hashed again.
    await copyFile(isAbsolute(realIndex) ? realIndex : join(root, realIndex), index).catch(() => undefined)
    await git(root, ['add', '-A', '--', '.'], index)
    return (await git(root, ['write-tree'], index)).trim() || null
  } catch {
    return null
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true })
  }
}

export async function diffTrees(root: string, before: string, after: string): Promise<ChangedFile[]> {
  if (before === after) return []
  const listing = await git(root, [
    'diff',
    '--relative',
    '--no-renames',
    '--name-status',
    '-z',
    before,
    after,
  ])
  const parts = listing.split('\0').filter(Boolean)
  const files: ChangedFile[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [code, file] = [parts[i], parts[i + 1]]
    const patch = await git(root, ['diff', '--relative', '--no-renames', before, after, '--', file])
    files.push({ file, status: STATUS[code[0]] ?? code, patch })
  }
  return files
}

export function gitTracker(): ChangeTracker {
  const baselines = new Map<string, string | null>()
  return {
    async begin(root, key) {
      baselines.set(key, await snapshotTree(root))
    },
    async changes(root, key) {
      const before = baselines.get(key)
      if (!before) return []
      try {
        const after = await snapshotTree(root)
        return after ? await diffTrees(root, before, after) : []
      } catch {
        return []
      }
    },
  }
}
