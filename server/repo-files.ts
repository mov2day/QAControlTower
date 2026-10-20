import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

const CACHE_MS = 5000
const MAX_FILES = 50_000
const cache = new Map<string, { at: number; files: string[] | null }>()

/**
 * Tracked and not-ignored files, relative to the repository root. Asking git means the list never
 * strays outside the repository and already honours .gitignore. Null when git cannot answer.
 */
export async function trackedFiles(repositoryPath: string, now = Date.now()): Promise<string[] | null> {
  const cached = cache.get(repositoryPath)
  if (cached && now - cached.at < CACHE_MS) return cached.files
  let files: string[] | null
  try {
    const { stdout } = await run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: repositoryPath,
      maxBuffer: 128 * 1024 * 1024,
      timeout: 10_000,
    })
    files = stdout.split('\0').filter(Boolean).slice(0, MAX_FILES)
  } catch {
    files = null
  }
  cache.set(repositoryPath, { at: now, files })
  return files
}

export interface DirectoryListing {
  dir: string
  /** Immediate subfolders with the number of files beneath each. */
  dirs: { path: string; name: string; files: number }[]
  /** Immediate files, capped. */
  files: string[]
  truncated: boolean
}

/** A relative folder path with no way out of the repository. */
export const safeDirectory = (dir: string): string | null => {
  const cleaned = dir.replace(/^\.?\/+|\/+$/g, '')
  if (cleaned.includes('\\') || cleaned.split('/').some((segment) => segment === '..')) return null
  return cleaned
}

export function listDirectory(files: string[], dir: string, limit = 100): DirectoryListing {
  const prefix = dir ? `${dir}/` : ''
  const folders = new Map<string, number>()
  const here: string[] = []
  for (const file of files) {
    if (!file.startsWith(prefix)) continue
    const rest = file.slice(prefix.length)
    const slash = rest.indexOf('/')
    if (slash === -1) here.push(rest)
    else folders.set(rest.slice(0, slash), (folders.get(rest.slice(0, slash)) ?? 0) + 1)
  }
  return {
    dir,
    dirs: [...folders.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, count]) => ({ name, path: `${prefix}${name}`, files: count })),
    files: here.sort().slice(0, limit),
    truncated: here.length > limit,
  }
}
