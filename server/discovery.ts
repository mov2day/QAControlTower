import { constants, type Dirent } from 'node:fs'
import { access, readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { hashFolder } from './folder-hash.js'
import type { Repository, SkillRef, SkillSource } from '../src/types.js'

export const TOWER_CATALOG_DIR = resolve('data', 'catalog', 'skills')

/** Written into a seeded folder so the Tower can tell its own copies from skills people added. */
export const BUILTIN_MARKER = '.tower-builtin'

const exists = async (path: string) => {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    return false
  }
}

export async function discoverRepositories(roots: string[]): Promise<Repository[]> {
  const found = new Map<string, Repository>()
  for (const root of roots) {
    let entries: Dirent[]
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const path = join(root, entry.name)
      if (!(await exists(join(path, '.git')))) continue
      found.set(path, {
        name: entry.name,
        path,
        hasOpenCodeDir: await exists(join(path, '.opencode')),
        bindingId: null,
      })
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Validated per OpenCode's rule: must equal the folder name. */
const NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/

interface Frontmatter {
  name?: string
  description?: string
}

/** Minimal YAML frontmatter reader — only the scalar keys OpenCode recognises. */
export function parseFrontmatter(content: string): Frontmatter {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(content)
  if (!match) return {}
  const result: Frontmatter = {}
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^(name|description)\s*:\s*(.*)$/.exec(line)
    if (!pair) continue
    let value = pair[2].trim()
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length > 1) ||
      (value.startsWith("'") && value.endsWith("'") && value.length > 1)
    ) {
      value = value.slice(1, -1)
    }
    result[pair[1] as 'name' | 'description'] = value
  }
  return result
}

async function readSkillFolder(
  skillsDir: string,
  source: SkillSource,
  external: boolean,
): Promise<SkillRef[]> {
  let entries: Dirent[]
  try {
    entries = await readdir(skillsDir, { withFileTypes: true })
  } catch {
    return []
  }
  const skills: SkillRef[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const location = join(skillsDir, entry.name, 'SKILL.md')
    let content: string
    try {
      content = await readFile(location, 'utf8')
    } catch {
      continue
    }
    const { name, description } = parseFrontmatter(content)
    // OpenCode ignores a skill whose frontmatter name does not match its folder.
    if (!name || !description || name !== entry.name || !NAME_PATTERN.test(name)) continue
    skills.push({
      id: name,
      description,
      source,
      location,
      // The whole folder: references and scripts a skill points at are part of what the agent receives.
      hash: await hashFolder(join(skillsDir, entry.name)),
      external,
      ...(source === 'tower-catalog' && (await exists(join(skillsDir, entry.name, BUILTIN_MARKER)))
        ? { builtIn: true }
        : {}),
    })
  }
  return skills
}

/**
 * Discovers every skill OpenCode would see for a repo, plus the Tower-owned catalog.
 * Repo-local skills win over globals of the same id, matching OpenCode's precedence.
 */
export async function discoverSkills(repositoryPath: string | null): Promise<SkillRef[]> {
  const home = homedir()
  const sources: Array<[string, SkillSource, boolean]> = [
    [TOWER_CATALOG_DIR, 'tower-catalog', true],
    [join(home, '.config', 'opencode', 'skills'), 'global-opencode', true],
    [join(home, '.claude', 'skills'), 'global-claude', true],
    [join(home, '.agents', 'skills'), 'global-agents', true],
  ]
  if (repositoryPath) {
    sources.push(
      [join(repositoryPath, '.opencode', 'skills'), 'repo-opencode', false],
      [join(repositoryPath, '.claude', 'skills'), 'repo-claude', false],
      [join(repositoryPath, '.agents', 'skills'), 'repo-agents', false],
    )
  }

  const byId = new Map<string, SkillRef>()
  for (const [dir, source, external] of sources) {
    for (const skill of await readSkillFolder(dir, source, external)) {
      byId.set(skill.id, skill)
    }
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
}
