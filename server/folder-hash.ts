import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const SKIP = new Set(['.git', 'node_modules'])
const MAX_FILES = 2000
const MAX_BYTES = 20 * 1024 * 1024

/**
 * One identity for a folder's content: every file's relative path and bytes, in a fixed order. Symlinks are
 * not followed. A folder too large to hash within the caps gets a hash that includes that fact, so it never
 * matches a smaller one by accident.
 */
export async function hashFolder(root: string): Promise<string> {
  const hash = createHash('sha256')
  let files = 0
  let bytes = 0
  let truncated = false
  const walk = async (dir: string, relative: string): Promise<void> => {
    let names: string[]
    try {
      names = (await readdir(dir)).sort()
    } catch {
      return
    }
    for (const name of names) {
      if (SKIP.has(name) || truncated) continue
      const path = join(dir, name)
      const rel = relative ? `${relative}/${name}` : name
      const info = await lstat(path).catch(() => null)
      if (!info || info.isSymbolicLink()) continue
      if (info.isDirectory()) {
        await walk(path, rel)
      } else if (info.isFile()) {
        if (++files > MAX_FILES || (bytes += info.size) > MAX_BYTES) {
          truncated = true
          continue
        }
        hash.update(`${rel}\0`).update(await readFile(path)).update('\0')
      }
    }
  }
  await walk(root, '')
  if (truncated) hash.update('truncated')
  return hash.digest('hex').slice(0, 16)
}
