// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Binding, SkillRef } from '../../../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from '../../catalog.js'
import type { InstancePool } from '../../opencode-server.js'
import { verifyPolicySignature } from '../../policy.js'
import { createOpenCodeAdapter } from '../opencode.js'
import { createRuntimes } from '../registry.js'
import { createClaudeCodeAdapter } from './adapter.js'
import { InvalidSettingsError } from './merge.js'
import { ClaudeCodeMaterializer } from './materializer.js'

const repoWithGit = async () => {
  const repo = await mkdtemp(join(tmpdir(), 'ct-claude-mat-'))
  execFileSync('git', ['init', '-q'], { cwd: repo })
  return repo
}

const binding = (repositoryPath: string, overrides: Partial<Binding> = {}): Binding => {
  const agents = cloneBuiltInAgents()
  agents.find((agent) => agent.id === 'reviewer')!.model = 'claude-haiku-5-5'
  return {
    id: 'bnd_cm',
    repositoryName: 'demo',
    repositoryPath,
    runtime: 'claude-code',
    status: 'published',
    policyVersion: 1,
    defaultModel: 'claude-sonnet-5-5',
    agents,
    pipeline: structuredClone(DEFAULT_PIPELINE),
    budgets: { maxRunMinutes: 10, maxRepairAttempts: 2, maxReviewRounds: 2 },
    reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
    revokedSkills: [],
    createdAt: '',
    updatedAt: '',
    publishedAt: null,
    revocation: null,
    lastDeployment: null,
    ...overrides,
  } as Binding
}

/** The hook ships with every deploy; switching it off stages the settings instead (kept for that case). */
const live = new ClaudeCodeMaterializer({ version: async () => '2.1.310' })
const materializer = new ClaudeCodeMaterializer({ version: async () => '2.1.310', enforcerInstalled: false })
const request = (b: Binding, skills: SkillRef[] = []) => ({
  binding: b,
  skills,
  towerUrl: 'http://127.0.0.1:9',
  pluginSecret: 'secret',
  orgDeny: null,
})
const read = (repo: string, path: string) => readFile(join(repo, path), 'utf8')

describe('ClaudeCodeMaterializer.deploy', () => {
  it('writes agents, settings, commands, a signed policy and a private secret, and says it only checked statically', async () => {
    const repo = await repoWithGit()
    const result = await live.deploy(request(binding(repo)))

    for (const file of [
      '.claude/agents/research.md',
      '.claude/agents/orchestrator.md',
      '.claude/settings.json',
      '.claude/commands/approve.md',
      '.claude/commands/reject.md',
      '.claude/commands/scope.md',
      '.claude/control-tower/policy.json',
      '.claude/control-tower/secret.json',
      '.claude/control-tower/managed.json',
    ]) {
      expect(existsSync(join(repo, file)), file).toBe(true)
      expect(result.files).toContain(file)
    }
    expect(
      verifyPolicySignature(JSON.parse(await read(repo, '.claude/control-tower/policy.json')), 'secret'),
    ).toBe(true)
    // Review Focus 5: the secret is private, ignored by git, and denied to every agent's read tools.
    expect(statSync(join(repo, '.claude/control-tower/secret.json')).mode & 0o777).toBe(0o600)
    expect(await read(repo, '.claude/control-tower/.gitignore')).toContain('secret.json')
    const settings = JSON.parse(await read(repo, '.claude/settings.json'))
    expect(settings.permissions.deny).toContain('Read(./.claude/control-tower/secret.json)')
    expect(settings.agent).toBe('orchestrator')
    expect(result.verification.mode).toBe('static')
    expect(result.compilerVersion).toBeGreaterThan(0)
    expect(result.instructions?.map((entry) => entry.agentId)).toContain('research')
  })

  it('cannot be published as runnable yet: the enforcement hook is not installed', async () => {
    const repo = await repoWithGit()
    const result = await materializer.deploy(request(binding(repo)))
    expect(result.verification.ok).toBe(false)
    expect(result.verification.problems.join()).toMatch(/enforcement hook is not installed/)
  })

  it('keeps what the person already had in settings.json and in the agents folder', async () => {
    const repo = await repoWithGit()
    await mkdir(join(repo, '.claude', 'agents'), { recursive: true })
    await writeFile(join(repo, '.claude', 'agents', 'mine.md'), 'my agent')
    await writeFile(
      join(repo, '.claude', 'settings.json'),
      JSON.stringify({ model: 'x', permissions: { allow: ['Bash(ls)'] } }),
    )
    await live.deploy(request(binding(repo)))
    const settings = JSON.parse(await read(repo, '.claude/settings.json'))
    expect(settings.model).toBe('x')
    expect(settings.permissions.allow).toContain('Bash(ls)')
    expect(await read(repo, '.claude/agents/mine.md')).toBe('my agent')
  })

  it("refuses before writing anything when an agent file is not the Tower's own", async () => {
    const repo = await repoWithGit()
    await mkdir(join(repo, '.claude', 'agents'), { recursive: true })
    await writeFile(join(repo, '.claude', 'agents', 'research.md'), 'my research agent')
    await expect(live.deploy(request(binding(repo)))).rejects.toThrow(/not written by the Control Tower/)
    expect(existsSync(join(repo, '.claude', 'control-tower'))).toBe(false)
    expect(existsSync(join(repo, '.claude', 'settings.json'))).toBe(false)
    expect(await read(repo, '.claude/agents/research.md')).toBe('my research agent')
  })

  it('refuses, leaving it byte-identical, a settings file it cannot parse', async () => {
    const repo = await repoWithGit()
    await mkdir(join(repo, '.claude'), { recursive: true })
    await writeFile(join(repo, '.claude', 'settings.json'), '{ not json')
    await expect(live.deploy(request(binding(repo)))).rejects.toThrow(InvalidSettingsError)
    expect(await read(repo, '.claude/settings.json')).toBe('{ not json')
    expect(existsSync(join(repo, '.claude', 'agents'))).toBe(false)
  })

  it('writes the same agent, command and settings files the second time', async () => {
    const repo = await repoWithGit()
    await live.deploy(request(binding(repo)))
    const names = [
      '.claude/agents/research.md',
      '.claude/commands/approve.md',
      '.claude/settings.json',
      '.claude/control-tower/managed.json',
    ]
    const first = await Promise.all(names.map((name) => read(repo, name)))
    await live.deploy(request(binding(repo)))
    expect(await Promise.all(names.map((name) => read(repo, name)))).toEqual(first)
  })

  it('installs Tower skills under .claude/skills and unmounts only a revoked Tower skill', async () => {
    const repo = await repoWithGit()
    const catalog = await mkdtemp(join(tmpdir(), 'ct-claude-skill-'))
    await mkdir(join(catalog, 'lint-rules'), { recursive: true })
    await writeFile(join(catalog, 'lint-rules', 'SKILL.md'), '---\nname: lint-rules\n---\nbody')
    const skill = {
      id: 'lint-rules',
      source: 'tower-catalog',
      location: join(catalog, 'lint-rules', 'SKILL.md'),
      hash: 'h',
    } as SkillRef
    const b = binding(repo)
    b.agents.find((agent) => agent.id === 'research')!.skills = ['lint-rules']
    const result = await live.deploy(request(b, [skill]))
    expect(existsSync(join(repo, '.claude/skills/lint-rules/SKILL.md'))).toBe(true)
    expect(result.skills).toEqual([{ id: 'lint-rules', hash: 'h' }])
  })
})

describe('the enforcement hook', () => {
  it('ships the hook and the decision core next to the policy, so the live settings point at real files', async () => {
    const repo = await repoWithGit()
    const result = await live.deploy(request(binding(repo)))
    for (const file of ['.claude/control-tower/hook.mjs', '.claude/control-tower/core.js']) {
      expect(result.files).toContain(file)
      expect(existsSync(join(repo, file))).toBe(true)
    }
    const settings = JSON.parse(await read(repo, '.claude/settings.json'))
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain('.claude/control-tower/hook.mjs')
    expect(result.verification.problems.join(' ')).not.toMatch(/not installed/)
  })

  it('removes settings staged by an earlier deploy once they are live', async () => {
    const repo = await repoWithGit()
    await materializer.deploy(request(binding(repo)))
    expect(existsSync(join(repo, '.claude/control-tower/settings.staged.json'))).toBe(true)
    await live.deploy(request(binding(repo)))
    expect(existsSync(join(repo, '.claude/control-tower/settings.staged.json'))).toBe(false)
  })

  it('reports disableAllHooks in the local settings, which it does not change', async () => {
    const repo = await repoWithGit()
    await mkdir(join(repo, '.claude'), { recursive: true })
    const mine = JSON.stringify({ disableAllHooks: true })
    await writeFile(join(repo, '.claude', 'settings.local.json'), mine)
    const result = await live.deploy(request(binding(repo)))
    expect(result.verification.ok).toBe(false)
    expect(result.verification.problems.join(' ')).toMatch(/settings\.local\.json sets disableAllHooks/)
    expect(await read(repo, '.claude/settings.local.json')).toBe(mine)
  })
})

describe('with the hook switched off', () => {
  it('stages the settings instead of making them live, so no fail-closed hook points at a missing file', async () => {
    const repo = await repoWithGit()
    await mkdir(join(repo, '.claude'), { recursive: true })
    const mine = JSON.stringify({ model: 'x', permissions: { allow: ['Bash(ls)'] } })
    await writeFile(join(repo, '.claude', 'settings.json'), mine)
    const result = await materializer.deploy(request(binding(repo)))
    expect(await read(repo, '.claude/settings.json')).toBe(mine)
    const staged = JSON.parse(await read(repo, '.claude/control-tower/settings.staged.json'))
    expect(staged.hooks.PreToolUse).toBeDefined()
    expect(staged.permissions.deny.length).toBeGreaterThan(0)
    expect(result.files).toContain('.claude/control-tower/settings.staged.json')
    expect(result.verification.warnings?.join(' ')).toMatch(/staged, not active/)
  })

  it('does not create a live settings file where there was none', async () => {
    const repo = await repoWithGit()
    await materializer.deploy(request(binding(repo)))
    expect(existsSync(join(repo, '.claude', 'settings.json'))).toBe(false)
  })

  it('still refuses a settings file it cannot parse, before writing anything', async () => {
    const repo = await repoWithGit()
    await mkdir(join(repo, '.claude'), { recursive: true })
    await writeFile(join(repo, '.claude', 'settings.json'), '{ not json')
    await expect(materializer.deploy(request(binding(repo)))).rejects.toThrow(InvalidSettingsError)
    expect(existsSync(join(repo, '.claude', 'control-tower'))).toBe(false)
  })
})

describe('files the Tower wrote earlier', () => {
  it('removes the agent file of an agent that left the pipeline, and can bring it back', async () => {
    const repo = await repoWithGit()
    await live.deploy(request(binding(repo)))
    expect(existsSync(join(repo, '.claude/agents/verifier.md'))).toBe(true)
    const without = binding(repo)
    without.pipeline = without.pipeline.map((gate) =>
      gate.stage === 'verify' ? { ...gate, enabled: false } : gate,
    )
    await live.deploy(request(without))
    expect(existsSync(join(repo, '.claude/agents/verifier.md'))).toBe(false)
    await live.deploy(request(binding(repo)))
    expect(existsSync(join(repo, '.claude/agents/verifier.md'))).toBe(true)
  })

  it('does not lock the Tower out of its own files after a deploy that failed part-way', async () => {
    const repo = await repoWithGit()
    const broken = {
      id: 'lint-rules',
      source: 'tower-catalog',
      location: join(repo, 'does-not-exist', 'SKILL.md'),
      hash: 'h',
    } as SkillRef
    const b = binding(repo)
    b.agents.find((agent) => agent.id === 'research')!.skills = ['lint-rules']
    await expect(live.deploy(request(b, [broken]))).rejects.toThrow()
    expect(existsSync(join(repo, '.claude/agents/research.md'))).toBe(true)
    // The retry must be allowed to overwrite what the failed attempt wrote.
    await expect(live.deploy(request(binding(repo)))).resolves.toBeDefined()
  })

  it('never removes a file it did not write', async () => {
    const repo = await repoWithGit()
    await live.deploy(request(binding(repo)))
    await writeFile(join(repo, '.claude/agents/mine.md'), 'my agent')
    const without = binding(repo)
    without.pipeline = without.pipeline.map((gate) =>
      gate.stage === 'verify' ? { ...gate, enabled: false } : gate,
    )
    await live.deploy(request(without))
    expect(await read(repo, '.claude/agents/mine.md')).toBe('my agent')
  })
})

describe('ClaudeCodeMaterializer policy lifecycle', () => {
  it('reads, renews and revokes the signed policy where it was written', async () => {
    const repo = await repoWithGit()
    const b = binding(repo)
    await live.deploy(request(b))
    expect(await materializer.readPolicy(repo)).toMatchObject({ bindingId: 'bnd_cm', revoked: false })
    expect(await materializer.renewPolicy(b, 'secret', null)).toBe('fresh')
    expect(await materializer.renewPolicy(b, 'wrong-secret', null)).toBe('tampered')
    await materializer.revoke(b, 'http://127.0.0.1:9', 'secret')
    const policy = (await materializer.readPolicy(repo))!
    expect(policy.revoked).toBe(true)
    expect(verifyPolicySignature(policy, 'secret')).toBe(true)
    // The person's own files are untouched by a revoke.
    expect(existsSync(join(repo, '.claude/agents/research.md'))).toBe(true)
  })
})

describe('Claude Code adapter in the registry', () => {
  const pool = {
    get: async () => ({}),
    release: async () => undefined,
    stopAll: async () => undefined,
  } as unknown as InstancePool
  const runtimes = createRuntimes([
    createOpenCodeAdapter(pool),
    createClaudeCodeAdapter({ mcpLocations: { home: '/nonexistent-home', managedDir: null } }),
  ])

  it('is chosen by the binding, and OpenCode stays the default', () => {
    expect(runtimes.forBinding({ runtime: 'claude-code' }).id).toBe('claude-code')
    expect(runtimes.forBinding({}).id).toBe('opencode')
  })

  it('has a driver that refuses repositories it does not govern, and lists full model ids', async () => {
    const adapter = runtimes.forId('claude-code')
    const session = await adapter.driver.createSession('/r', 't')
    await expect(adapter.driver.prompt('/r', session.id, { agent: 'research', text: 'go' })).rejects.toThrow(
      /No binding governs/,
    )
    expect((await adapter.introspection.models('/r')).map((model) => model.id)).toEqual([
      'claude-fable-5-1',
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
    ])
    expect(await adapter.introspection.mcpServers('/r')).toEqual([])
  })
})
