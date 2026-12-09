import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SkillRef } from '../src/types.js'
import { SKILL_ID } from './schemas.js'
import { BUILTIN_MARKER, TOWER_CATALOG_DIR, discoverSkills, parseFrontmatter } from './discovery.js'

export const BUILTIN_SKILLS_SOURCE = join(dirname(fileURLToPath(import.meta.url)), 'assets', 'skills')

export type TestStack = 'playwright' | 'karate' | 'mobile'

/** Per stack: the authoring skill for most stages and the trimmed one for the executer. */
export const STACK_SKILLS: Record<TestStack, { authoring: string; execution: string; label: string }> = {
  playwright: { authoring: 'playwright-testing', execution: 'playwright-execution', label: 'Playwright' },
  karate: { authoring: 'karate-api-testing', execution: 'karate-execution', label: 'Karate (Gradle)' },
  mobile: { authoring: 'mobile-testing', execution: 'mobile-execution', label: 'Mobile (Appium, Maestro)' },
}

/**
 * QA craft skills that apply to any stack, and the agents that take each. They hold the reasoning a
 * principal QA engineer brings (what to test, what a failure means, whether a test can be trusted);
 * the stack skills hold how to write it in one framework.
 */
export const CRAFT_SKILLS: Record<string, string[]> = {
  'qa-test-design': ['research', 'planner', 'implementer', 'reviewer'],
  'qa-failure-triage': ['implementer', 'executer', 'verifier', 'reviewer'],
  'qa-test-review': ['verifier', 'reviewer'],
  'qa-non-functional': ['planner', 'implementer', 'reviewer'],
  'env-setup': ['setup'],
}

export const BUILTIN_SKILL_IDS: string[] = [
  ...Object.values(STACK_SKILLS).flatMap((entry) => [entry.authoring, entry.execution]),
  ...Object.keys(CRAFT_SKILLS),
]

/** Which agents get which kind of skill. The executer only needs to run and read results. */
export const AUTHORING_AGENTS = ['research', 'planner', 'implementer', 'verifier', 'reviewer']
export const EXECUTION_AGENTS = ['executer']

const exists = (path: string) =>
  access(path, constants.F_OK).then(
    () => true,
    () => false,
  )

async function listFiles(dir: string, base = ''): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(join(dir, base), { withFileTypes: true })) {
    const relative = join(base, entry.name)
    if (entry.name === BUILTIN_MARKER) continue
    if (entry.isDirectory()) found.push(...(await listFiles(dir, relative)))
    else found.push(relative)
  }
  return found.sort()
}

/** Hash of every file in a skill folder (names and bytes), ignoring the marker. */
export async function folderHash(dir: string): Promise<string> {
  const hash = createHash('sha256')
  for (const file of await listFiles(dir)) {
    hash.update(file)
    hash.update(await readFile(join(dir, file)))
  }
  return hash.digest('hex')
}

export interface SeedResult {
  installed: string[]
  updated: string[]
  /** An id the Tower would own but a person already created: left untouched. */
  skipped: string[]
}

/**
 * Copies the shipped skills into the Tower catalog. Built-ins are read-only: an edited copy is replaced
 * with the shipped one. A folder with the same id that the Tower did not create is never overwritten.
 */
export async function seedBuiltInSkills(
  catalogDir = TOWER_CATALOG_DIR,
  sourceDir = BUILTIN_SKILLS_SOURCE,
  ids = BUILTIN_SKILL_IDS,
): Promise<SeedResult> {
  const result: SeedResult = { installed: [], updated: [], skipped: [] }
  await mkdir(catalogDir, { recursive: true })
  for (const id of ids) {
    const source = join(sourceDir, id)
    if (!(await exists(join(source, 'SKILL.md')))) continue
    const target = join(catalogDir, id)
    if (await exists(target)) {
      if (!(await exists(join(target, BUILTIN_MARKER)))) {
        result.skipped.push(id)
        continue
      }
      if ((await folderHash(target)) === (await folderHash(source))) continue
      await rm(target, { recursive: true, force: true })
      result.updated.push(id)
    } else {
      result.installed.push(id)
    }
    await cp(source, target, { recursive: true })
    await writeFile(join(target, BUILTIN_MARKER), 'Shipped with the Control Tower. Fork it to customise.\n')
  }
  return result
}

export interface StackDetection {
  stack: TestStack
  evidence: string[]
}

const readIfExists = (path: string) => readFile(path, 'utf8').catch(() => '')

/** Which test stacks a repository already uses, with the files that prove it. */
export async function detectTestStacks(repositoryPath: string): Promise<StackDetection[]> {
  const found: StackDetection[] = []
  const pkg = await readIfExists(join(repositoryPath, 'package.json'))
  const gradle = [
    await readIfExists(join(repositoryPath, 'build.gradle')),
    await readIfExists(join(repositoryPath, 'build.gradle.kts')),
  ].join('\n')
  const any = async (...paths: string[]) => {
    const hits: string[] = []
    for (const path of paths) if (await exists(join(repositoryPath, path))) hits.push(path)
    return hits
  }

  const playwright = await any(
    'playwright.config.ts',
    'playwright.config.js',
    'playwright.config.mjs',
    'playwright.config.cjs',
  )
  if (/"@playwright\/test"/.test(pkg)) playwright.push('package.json: @playwright/test')
  if (playwright.length > 0) found.push({ stack: 'playwright', evidence: playwright })

  const karate = await any(
    'karate-config.js',
    'src/test/resources/karate-config.js',
    'src/test/java/karate-config.js',
  )
  if (/karate/i.test(gradle)) karate.push('build.gradle: karate')
  if (karate.length > 0) found.push({ stack: 'karate', evidence: karate })

  const mobile = await any('.maestro', 'wdio.conf.ts', 'wdio.conf.js')
  if (/"(appium|@wdio\/appium-service)"/.test(pkg)) mobile.push('package.json: appium')
  if (/io\.appium/.test(gradle)) mobile.push('build.gradle: io.appium')
  if (mobile.length > 0) found.push({ stack: 'mobile', evidence: mobile })

  return found
}

/** The skill ids a stack contributes to an agent, or none when that agent does not take them. */
export function skillsForAgent(stack: TestStack, agentId: string): string[] {
  if (AUTHORING_AGENTS.includes(agentId)) return [STACK_SKILLS[stack].authoring]
  if (EXECUTION_AGENTS.includes(agentId)) return [STACK_SKILLS[stack].execution]
  return []
}

/** The stack-agnostic QA craft skills an agent takes, or none. */
export function craftSkillsForAgent(agentId: string): string[] {
  return Object.entries(CRAFT_SKILLS)
    .filter(([, agents]) => agents.includes(agentId))
    .map(([id]) => id)
}

export interface ImportRequest {
  /** The discovered skill to copy. */
  id: string
  /** Where it was discovered from; global skills need none. */
  repositoryPath: string | null
  /** Catalog id for the copy. Required when the source is a built-in. */
  as?: string
}

/**
 * Copies a discovered skill into the Tower catalog as an ordinary, editable skill. Importing never
 * overwrites anything, and never reuses a built-in id. The caller has already authorised the person.
 */
export async function importSkill(
  request: ImportRequest,
  catalogDir = TOWER_CATALOG_DIR,
): Promise<{ id: string; hash: string; source: SkillRef }> {
  const discovered = await discoverSkills(request.repositoryPath)
  const source = discovered.find((skill) => skill.id === request.id)
  if (!source) throw new Error(`Skill "${request.id}" was not found.`)
  const targetId = request.as ?? source.id
  if (!SKILL_ID.test(targetId) || targetId.length > 100) throw new Error('Invalid skill id.')
  if (BUILTIN_SKILL_IDS.includes(targetId)) throw new Error(`"${targetId}" is a built-in skill id.`)
  if (source.builtIn && !request.as) throw new Error('A built-in skill can only be forked under a new id.')
  if (source.source === 'tower-catalog' && !source.builtIn && !request.as) {
    throw new Error('That skill is already in the catalog.')
  }
  const target = join(catalogDir, targetId)
  if (await exists(target)) throw new Error(`A catalog skill named "${targetId}" already exists.`)

  const sourceDir = dirname(source.location)
  await mkdir(catalogDir, { recursive: true })
  await cp(sourceDir, target, {
    recursive: true,
    filter: (path) => !path.endsWith(BUILTIN_MARKER),
  })
  const skillFile = join(target, 'SKILL.md')
  const content = await readFile(skillFile, 'utf8')
  const { name } = parseFrontmatter(content)
  if (name !== targetId) {
    // The runtimes ignore a skill whose frontmatter name differs from its folder.
    const renamed = content.replace(
      /^(﻿?---\r?\n[\s\S]*?\bname\s*:\s*).*$/m,
      (_match, head: string) => `${head}${targetId}`,
    )
    await writeFile(skillFile, renamed, 'utf8')
  }
  const written = await readFile(skillFile, 'utf8')
  return { id: targetId, hash: createHash('sha256').update(written).digest('hex').slice(0, 16), source }
}
