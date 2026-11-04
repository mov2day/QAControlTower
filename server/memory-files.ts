import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { RuntimeId } from '../src/types.js'
import { memorySection, type MemoryEntry } from './repo-memory.js'

export const MEMORY_BEGIN = '<!-- control-tower-memory:begin -->'
export const MEMORY_END = '<!-- control-tower-memory:end -->'

/** The file each runtime reads on its own for project instructions. */
export const memoryFileFor = (runtime: RuntimeId | undefined): string =>
  runtime === 'claude-code' ? 'CLAUDE.md' : 'AGENTS.md'

const read = async (path: string): Promise<string | null> => {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

/** Replaces, appends or removes the Tower's memory block; the person's own text around it is never touched. */
export function mergeMemoryBlock(existing: string | null, section: string | null): string | null {
  const begin = existing?.indexOf(MEMORY_BEGIN) ?? -1
  const end = existing?.indexOf(MEMORY_END) ?? -1
  const block = section === null ? null : `${MEMORY_BEGIN}\n${section.trimEnd()}\n${MEMORY_END}\n`
  if (existing === null || existing.trim() === '') return block
  if (begin < 0 && end < 0) return block === null ? existing : `${existing.replace(/\n*$/, '')}\n\n${block}`
  if (begin < 0 || end < begin || existing.indexOf(MEMORY_BEGIN, begin + 1) >= 0)
    throw new Error('The memory block in the repository file is damaged (markers missing or repeated), so it was left as it is.')
  const before = existing.slice(0, begin)
  const after = existing.slice(end + MEMORY_END.length).replace(/^\n/, '')
  if (block === null) return `${before.replace(/\n*$/, '')}${after ? `\n\n${after}` : '\n'}`.replace(/^\n+$/, '')
  return `${before}${block}${after}`
}

/** Writes the approved entries into the runtime's own instruction file, for sessions Tower does not launch. */
export async function syncMemoryFile(
  repositoryPath: string,
  runtime: RuntimeId | undefined,
  approved: MemoryEntry[],
): Promise<{ file: string; entries: number; hash: string | null; changed: boolean }> {
  const file = memoryFileFor(runtime)
  const path = join(repositoryPath, file)
  const section = memorySection(approved)
  const existing = await read(path)
  const next = mergeMemoryBlock(existing, section?.text ?? null)
  const result = { file, entries: approved.length, hash: section?.hash ?? null }
  if (next === existing || (next === null && existing === null)) return { ...result, changed: false }
  await mkdir(dirname(path), { recursive: true })
  const temp = join(dirname(path), `.${basename(path)}.tower-tmp`)
  await writeFile(temp, next ?? '', 'utf8')
  await rename(temp, path)
  return { ...result, changed: true }
}

const SCRIPT_NAMES = /^(test|test:.+|lint|typecheck|type-check|build|e2e|verify|check)$/

/** Facts a repository already states about itself, as proposals for an owner to review. */
export async function seedProposals(repositoryPath: string): Promise<{ kind: 'command' | 'convention'; content: string; evidenceRef: string }[]> {
  const out: { kind: 'command' | 'convention'; content: string; evidenceRef: string }[] = []
  const manager = (await read(join(repositoryPath, 'pnpm-lock.yaml'))) !== null
    ? 'pnpm'
    : (await read(join(repositoryPath, 'yarn.lock'))) !== null
      ? 'yarn'
      : 'npm'
  const pkg = await read(join(repositoryPath, 'package.json'))
  if (pkg) {
    try {
      const scripts = (JSON.parse(pkg) as { scripts?: Record<string, string> }).scripts ?? {}
      for (const [name, body] of Object.entries(scripts))
        if (SCRIPT_NAMES.test(name))
          out.push({ kind: 'command', content: `\`${manager} run ${name}\` runs \`${String(body).slice(0, 120)}\`.`, evidenceRef: `package.json#scripts.${name}` })
    } catch {
      /* an unreadable package.json simply seeds nothing */
    }
  }
  for (const file of ['CLAUDE.md', 'AGENTS.md']) {
    const text = await read(join(repositoryPath, file))
    if (!text) continue
    // The Tower's own block is never fed back into memory.
    const own = text.indexOf(MEMORY_BEGIN)
    const ownEnd = text.indexOf(MEMORY_END)
    const cleaned = own >= 0 && ownEnd > own ? text.slice(0, own) + text.slice(ownEnd + MEMORY_END.length) : text
    let taken = 0
    for (const line of cleaned.split('\n')) {
      const bullet = /^\s*[-*]\s+(.{8,200})$/.exec(line)
      if (bullet && /`[^`]+`/.test(bullet[1]) && taken < 8) {
        out.push({ kind: 'convention', content: bullet[1].trim(), evidenceRef: file })
        taken++
      }
    }
  }
  return out
}
