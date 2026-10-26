// @vitest-environment node
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Binding, SkillRef } from '../../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from '../catalog.js'
import { compilePluginPolicy, signPolicy, verifyPolicySignature } from '../policy.js'
import { CLAUDE_CODE_LAYOUT, OPENCODE_LAYOUT, type RuntimeLayout } from './layout.js'
import {
  installSkillsAt,
  policyPathOf,
  readPolicyAt,
  renewPolicyAt,
  revokePolicyAt,
  unmountSkillsAt,
} from './policy-file.js'

const binding = (repositoryPath: string): Binding =>
  ({
    id: 'bnd_pf',
    repositoryName: 'demo',
    repositoryPath,
    status: 'published',
    policyVersion: 1,
    defaultModel: null,
    agents: cloneBuiltInAgents(),
    pipeline: structuredClone(DEFAULT_PIPELINE),
    budgets: { maxRunMinutes: 5, maxRepairAttempts: 1 },
    reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
    revokedSkills: [],
    createdAt: '',
    updatedAt: '',
    publishedAt: null,
    revocation: null,
    lastDeployment: null,
  }) as Binding

const tmp = () => mkdtemp(join(tmpdir(), 'ct-policy-file-'))

describe('layouts', () => {
  it('place the policy where each runtime keeps it', () => {
    expect(policyPathOf('/r', OPENCODE_LAYOUT)).toBe('/r/.opencode/control-tower.policy.json')
    expect(policyPathOf('/r', CLAUDE_CODE_LAYOUT)).toBe('/r/.claude/control-tower/policy.json')
  })
})

describe.each([
  ['opencode', OPENCODE_LAYOUT],
  ['claude-code', CLAUDE_CODE_LAYOUT],
] as [string, RuntimeLayout][])('policy file in the %s layout', (_name, layout) => {
  const place = async (repo: string, secret = 'secret') => {
    const path = policyPathOf(repo, layout)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(
      path,
      JSON.stringify(signPolicy(compilePluginPolicy(binding(repo), 'http://127.0.0.1:9'), secret)),
    )
    return path
  }

  it('reads nothing when absent and the policy when present', async () => {
    const repo = await tmp()
    expect(await readPolicyAt(policyPathOf(repo, layout))).toBeNull()
    await place(repo)
    expect(await readPolicyAt(policyPathOf(repo, layout))).toMatchObject({ bindingId: 'bnd_pf' })
  })

  it('renews: missing, tampered, fresh, then renewed when forced', async () => {
    const repo = await tmp()
    const b = binding(repo)
    const path = policyPathOf(repo, layout)
    expect(await renewPolicyAt(path, b, 'secret', null)).toBe('missing')
    await place(repo)
    const edited = JSON.parse(await readFile(path, 'utf8'))
    edited.agents.research.edit.default = 'allow'
    await writeFile(path, JSON.stringify(edited))
    expect(await renewPolicyAt(path, b, 'secret', null)).toBe('tampered')
    await place(repo)
    expect(await renewPolicyAt(path, b, 'secret', null)).toBe('fresh')
    expect(await renewPolicyAt(path, b, 'secret', null, new Date(), true)).toBe('renewed')
  })

  it('revokes into a policy that still verifies', async () => {
    const repo = await tmp()
    const path = await place(repo)
    await revokePolicyAt(path, binding(repo), 'http://127.0.0.1:9', 'secret')
    const policy = (await readPolicyAt(path))!
    expect(policy.revoked).toBe(true)
    expect(verifyPolicySignature(policy, 'secret')).toBe(true)
  })

  it('installs Tower skills into the layout and unmounts only Tower-owned ones', async () => {
    const repo = await tmp()
    const catalog = await tmp()
    await mkdir(join(catalog, 'lint-rules'), { recursive: true })
    await writeFile(join(catalog, 'lint-rules', 'SKILL.md'), '---\nname: lint-rules\n---\nbody')
    const skill = {
      id: 'lint-rules',
      source: 'tower-catalog',
      location: join(catalog, 'lint-rules', 'SKILL.md'),
    } as SkillRef
    const own = { id: 'repo-skill', source: 'repo-claude', location: '/x/SKILL.md' } as SkillRef
    const written = await installSkillsAt(repo, layout, [skill, own])
    expect(written).toEqual([join(layout.dir, layout.skillsDir, 'lint-rules', 'SKILL.md')])
    expect(existsSync(join(repo, written[0]))).toBe(true)

    await mkdir(join(repo, layout.dir, layout.skillsDir, 'repo-skill'), { recursive: true })
    const removed = await unmountSkillsAt(repo, layout, ['lint-rules', 'repo-skill'], catalog)
    expect(removed).toEqual([join(layout.dir, layout.skillsDir, 'lint-rules')])
    expect(existsSync(join(repo, layout.dir, layout.skillsDir, 'repo-skill'))).toBe(true)
  })
})
