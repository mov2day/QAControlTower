import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Binding } from '../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from './catalog.js'
import {
  BUILTIN_SKILLS_SOURCE,
  BUILTIN_SKILL_IDS,
  CRAFT_SKILLS,
  STACK_SKILLS,
  craftSkillsForAgent,
  detectTestStacks,
  importSkill,
  seedBuiltInSkills,
  skillsForAgent,
} from './builtin-skills.js'
import { BUILTIN_MARKER, parseFrontmatter } from './discovery.js'
import { SKILL_ID } from './schemas.js'
import { TEMPLATES, applyTemplate } from './templates.js'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tower-skills-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  )

describe('shipped skills', () => {
  it('has one folder per built-in id, with a valid name, a description and a size budget', async () => {
    const folders = (await readdir(BUILTIN_SKILLS_SOURCE)).sort()
    expect(folders).toEqual([...BUILTIN_SKILL_IDS].sort())
    for (const id of BUILTIN_SKILL_IDS) {
      const content = await readFile(join(BUILTIN_SKILLS_SOURCE, id, 'SKILL.md'), 'utf8')
      const { name, description } = parseFrontmatter(content)
      expect(name, id).toBe(id)
      expect(SKILL_ID.test(id)).toBe(true)
      expect(description?.length ?? 0, id).toBeGreaterThan(20)
      const limit = id.endsWith('-execution') ? 2048 : 6144
      expect(Buffer.byteLength(content), `${id} is over its size budget`).toBeLessThanOrEqual(limit)
    }
  })

  it('keeps authoring skills away from the executer and execution skills away from everyone else', () => {
    for (const stack of Object.keys(STACK_SKILLS) as (keyof typeof STACK_SKILLS)[]) {
      expect(skillsForAgent(stack, 'implementer')).toEqual([STACK_SKILLS[stack].authoring])
      expect(skillsForAgent(stack, 'executer')).toEqual([STACK_SKILLS[stack].execution])
      expect(skillsForAgent(stack, 'orchestrator')).toEqual([])
      expect(skillsForAgent(stack, 'web-reader')).toEqual([])
    }
  })
})

describe('QA craft skills', () => {
  it('are built in, apply to any stack, and ship their reference files', async () => {
    expect(Object.keys(CRAFT_SKILLS).sort()).toEqual([
      'env-setup',
      'qa-failure-triage',
      'qa-non-functional',
      'qa-test-design',
      'qa-test-review',
    ])
    for (const id of Object.keys(CRAFT_SKILLS)) {
      expect(BUILTIN_SKILL_IDS).toContain(id)
      const body = await readFile(join(BUILTIN_SKILLS_SOURCE, id, 'SKILL.md'), 'utf8')
      // Every reference a skill points at must ship with it.
      const cited = [...body.matchAll(/`(references\/[\w.-]+\.md)`/g)].map((match) => match[1])
      expect(cited.length, id).toBeGreaterThan(0)
      for (const file of cited) expect(await exists(join(BUILTIN_SKILLS_SOURCE, id, file)), file).toBe(true)
    }
  })

  it('go to the agents whose stage uses them and to nobody else', () => {
    expect(craftSkillsForAgent('planner')).toEqual(['qa-test-design', 'qa-non-functional'])
    expect(craftSkillsForAgent('executer')).toEqual(['qa-failure-triage'])
    expect(craftSkillsForAgent('verifier')).toEqual(['qa-failure-triage', 'qa-test-review'])
    expect(craftSkillsForAgent('reviewer')).toEqual(Object.keys(CRAFT_SKILLS).filter((id) => id !== 'env-setup'))
    expect(craftSkillsForAgent('setup')).toEqual(['env-setup'])
    expect(craftSkillsForAgent('orchestrator')).toEqual([])
    expect(craftSkillsForAgent('web-reader')).toEqual([])
  })

  it('point the stack skills at reference files that exist', async () => {
    for (const id of Object.values(STACK_SKILLS).map((entry) => entry.authoring)) {
      expect(await exists(join(BUILTIN_SKILLS_SOURCE, id, 'references', 'patterns.md')), id).toBe(true)
    }
  })
})

describe('seeding', () => {
  it('installs, is idempotent, and restores an edited built-in', async () => {
    const catalog = join(dir, 'catalog')
    const first = await seedBuiltInSkills(catalog)
    expect(first.installed.sort()).toEqual([...BUILTIN_SKILL_IDS].sort())
    expect(await exists(join(catalog, 'playwright-testing', BUILTIN_MARKER))).toBe(true)
    expect(await exists(join(catalog, 'playwright-testing', 'references', 'locators.md'))).toBe(true)

    const second = await seedBuiltInSkills(catalog)
    expect(second).toEqual({ installed: [], updated: [], skipped: [] })

    await writeFile(join(catalog, 'karate-execution', 'SKILL.md'), 'tampered')
    const third = await seedBuiltInSkills(catalog)
    expect(third.updated).toEqual(['karate-execution'])
    expect(await readFile(join(catalog, 'karate-execution', 'SKILL.md'), 'utf8')).toContain(
      'Karate execution',
    )
  })

  it('never overwrites a catalog skill a person created with a built-in id', async () => {
    const catalog = join(dir, 'catalog')
    await mkdir(join(catalog, 'mobile-testing'), { recursive: true })
    await writeFile(join(catalog, 'mobile-testing', 'SKILL.md'), 'mine')
    const result = await seedBuiltInSkills(catalog)
    expect(result.skipped).toEqual(['mobile-testing'])
    expect(await readFile(join(catalog, 'mobile-testing', 'SKILL.md'), 'utf8')).toBe('mine')
  })
})

describe('stack detection', () => {
  const repo = async (files: Record<string, string>) => {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(join(dir, path, '..'), { recursive: true })
      await writeFile(join(dir, path), content)
    }
    return dir
  }

  it('finds Playwright, Karate (Gradle) and mobile setups, each with evidence', async () => {
    const path = await repo({
      'package.json': '{"devDependencies":{"@playwright/test":"1","appium":"2"}}',
      'build.gradle': "testImplementation 'com.intuit.karate:karate-junit5:1.4.1'",
      '.maestro/login.yaml': 'appId: x',
    })
    const found = await detectTestStacks(path)
    expect(found.map((entry) => entry.stack).sort()).toEqual(['karate', 'mobile', 'playwright'])
    expect(found.find((entry) => entry.stack === 'mobile')!.evidence).toContain('.maestro')
  })

  it('finds nothing in a plain repository', async () => {
    expect(await detectTestStacks(await repo({ 'package.json': '{}' }))).toEqual([])
  })
})

describe('import and fork', () => {
  const repoSkill = async (name: string) => {
    const folder = join(dir, 'repo', '.claude', 'skills', name)
    await mkdir(folder, { recursive: true })
    await writeFile(
      join(folder, 'SKILL.md'),
      `---\nname: ${name}\ndescription: A skill for tests\n---\nBody\n`,
    )
    await writeFile(join(folder, 'extra.md'), 'more')
    return join(dir, 'repo')
  }

  it('copies a discovered skill into the catalog and can rename it', async () => {
    const repositoryPath = await repoSkill('team-checklist')
    const catalog = join(dir, 'catalog')
    const result = await importSkill(
      { id: 'team-checklist', repositoryPath, as: 'team-checklist-v2' },
      catalog,
    )
    expect(result.id).toBe('team-checklist-v2')
    const copied = await readFile(join(catalog, 'team-checklist-v2', 'SKILL.md'), 'utf8')
    expect(parseFrontmatter(copied).name).toBe('team-checklist-v2')
    expect(await exists(join(catalog, 'team-checklist-v2', 'extra.md'))).toBe(true)
    await expect(
      importSkill({ id: 'team-checklist', repositoryPath, as: 'team-checklist-v2' }, catalog),
    ).rejects.toThrow(/already exists/)
  })

  it('refuses a built-in id and an unknown skill', async () => {
    const repositoryPath = await repoSkill('team-checklist')
    const catalog = join(dir, 'catalog')
    await expect(
      importSkill({ id: 'team-checklist', repositoryPath, as: 'playwright-testing' }, catalog),
    ).rejects.toThrow(/built-in/)
    await expect(importSkill({ id: 'nope-nothing', repositoryPath }, catalog)).rejects.toThrow(/not found/)
  })
})

describe('stack templates', () => {
  const binding = (): Binding =>
    ({
      id: 'b',
      status: 'draft',
      repositoryPath: '/r',
      agents: cloneBuiltInAgents(),
      pipeline: structuredClone(DEFAULT_PIPELINE),
      defaultModel: 'p/m',
      budgets: { maxRunMinutes: 5, maxRepairAttempts: 1 },
      reviewPolicy: { assertionChanges: false, sensitivePaths: [] },
      revokedSkills: [],
    }) as unknown as Binding

  it('has a template for each stack and each one mounts that stack plus the QA craft skills', () => {
    const stacks = TEMPLATES.flatMap((entry) => (entry.stack ? [entry.stack] : []))
    expect(stacks.sort()).toEqual(['karate', 'mobile', 'playwright'])
    for (const template of TEMPLATES) {
      if (!template.stack) continue
      const result = applyTemplate(binding(), template.id, template.defaults)
      const skills = (id: string) => result.agents.find((agent) => agent.id === id)!.skills
      expect(skills('implementer')).toEqual([
        STACK_SKILLS[template.stack].authoring,
        ...craftSkillsForAgent('implementer'),
      ])
      expect(skills('executer')).toEqual([STACK_SKILLS[template.stack].execution, 'qa-failure-triage'])
      expect(skills('orchestrator')).toEqual([])
      expect(result.pipeline.every((gate) => gate.enabled)).toBe(true)
      expect(result.budgets.onTestFailure).toBeUndefined()
    }
  })

  it('offers a read-only test plan template that changes no code and runs nothing', () => {
    const template = TEMPLATES.find((entry) => entry.id === 'qa-test-plan')!
    // Values the template does not ask for grant nothing, whatever the caller sends.
    const result = applyTemplate(binding(), template.id, {
      testPath: 'src/**',
      command: 'npm run deploy',
      stagingHost: 'staging.example.test',
    })
    const get = (id: string) => result.agents.find((agent) => agent.id === id)!
    expect(result.pipeline.filter((gate) => gate.enabled).map((gate) => gate.stage)).toEqual([
      'research',
      'plan',
    ])
    expect(get('implementer').authority.edit.allow).toEqual([])
    expect(get('executer').authority.bash.allow).toEqual([])
    expect(get('planner').authority.edit.allow).toEqual(['docs/plans/**'])
    expect(get('web-reader').authority.webfetch.allow).toEqual(['https://staging.example.test/*'])
    expect(get('planner').skills).toEqual(['qa-test-design', 'qa-non-functional'])
    expect(get('research').skills).toEqual(['qa-test-design'])
  })

  it('offers a failure triage template that runs one command, edits nothing and reports failures', () => {
    const template = TEMPLATES.find((entry) => entry.id === 'failure-triage')!
    const result = applyTemplate(binding(), template.id, { ...template.defaults, testPath: 'tests/**' })
    const get = (id: string) => result.agents.find((agent) => agent.id === id)!
    expect(result.pipeline.filter((gate) => gate.enabled).map((gate) => gate.stage)).toEqual([
      'research',
      'execute',
      'verify',
    ])
    expect(get('implementer').authority.edit.allow).toEqual([])
    expect(get('executer').authority.bash.allow).toEqual(['npm test'])
    expect(get('executer').skills).toEqual(['qa-failure-triage'])
    expect(get('verifier').skills).toEqual(['qa-failure-triage', 'qa-test-review'])
    expect(result.budgets.onTestFailure).toBe('report')
    expect(() =>
      applyTemplate(binding(), template.id, { ...template.defaults, command: 'npm test; rm -rf /' }),
    ).toThrow(/single plain command/)
  })

  it('switches every stage back on when a stack template follows a narrower one', () => {
    const b = binding()
    const plan = TEMPLATES.find((entry) => entry.id === 'qa-test-plan')!
    b.pipeline = applyTemplate(b, plan.id, plan.defaults).pipeline
    const [playwright] = TEMPLATES
    expect(applyTemplate(b, playwright.id, playwright.defaults).pipeline.every((gate) => gate.enabled)).toBe(
      true,
    )
  })

  it('swaps the old stack skills and keeps skills the owner chose', () => {
    const b = binding()
    b.agents.find((agent) => agent.id === 'implementer')!.skills = ['playwright-testing', 'my-own-skill']
    const karate = TEMPLATES.find((entry) => entry.stack === 'karate')!
    const result = applyTemplate(b, karate.id, karate.defaults)
    expect(result.agents.find((agent) => agent.id === 'implementer')!.skills).toEqual([
      'my-own-skill',
      'karate-api-testing',
      ...craftSkillsForAgent('implementer'),
    ])
  })

  it('restricts the Karate and mobile templates the same way as Playwright', () => {
    const karate = TEMPLATES.find((entry) => entry.stack === 'karate')!
    const k = applyTemplate(binding(), karate.id, karate.defaults)
    expect(k.agents.find((agent) => agent.id === 'executer')!.authority.bash.allow).toEqual([
      './gradlew test --tests UsersRunner',
    ])
    const mobile = TEMPLATES.find((entry) => entry.stack === 'mobile')!
    const m = applyTemplate(binding(), mobile.id, mobile.defaults)
    expect(m.agents.find((agent) => agent.id === 'web-reader')!.authority.webfetch.allow).toEqual([])
    expect(m.agents.find((agent) => agent.id === 'implementer')!.authority.edit.allow).toEqual([
      '.maestro/**',
    ])
  })
})
