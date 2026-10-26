// @vitest-environment node
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from '../../catalog.js'
import type { Binding } from '../../../src/types.js'
import { compileClaudeCode, HOOK_COMMAND, type ClaudeSettings } from './compile.js'
import { InvalidSettingsError, mergeSettings, planAgentFiles, type ManagedManifest } from './merge.js'

const managed = (overrides: Partial<ClaudeSettings['permissions']> = {}): ClaudeSettings => ({
  agent: 'orchestrator',
  permissions: {
    defaultMode: 'dontAsk',
    allow: ['Read', 'Bash(npm test:*)'],
    deny: ['Edit(/.claude/**)', 'Bash(git push:*)'],
    ...overrides,
  },
  hooks: {
    PreToolUse: [
      { matcher: '*', hooks: [{ type: 'command', command: HOOK_COMMAND, timeout: 30, onFailure: 'block' }] },
    ],
    SessionStart: [{ hooks: [{ type: 'command', command: HOOK_COMMAND, timeout: 30, onFailure: 'block' }] }],
  },
  disableAllHooks: false,
})

const manifestOf = (settings: ReturnType<typeof mergeSettings>['manifest']): ManagedManifest => ({
  schema: 1,
  settings,
  files: [],
})

describe('mergeSettings', () => {
  it('keeps every key and entry the person wrote and adds the managed ones', () => {
    const existing = {
      model: 'sonnet',
      env: { A: '1' },
      permissions: { allow: ['Bash(ls)'], deny: ['Read(./secrets/**)'], additionalDirectories: ['../x'] },
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] }] },
    }
    const { settings } = mergeSettings(existing, managed(), null)
    const permissions = settings.permissions as Record<string, unknown>
    expect(settings.model).toBe('sonnet')
    expect(settings.env).toEqual({ A: '1' })
    expect(permissions.additionalDirectories).toEqual(['../x'])
    expect(permissions.allow).toEqual(['Bash(ls)', 'Read', 'Bash(npm test:*)'])
    expect(permissions.deny).toEqual(['Read(./secrets/**)', 'Edit(/.claude/**)', 'Bash(git push:*)'])
    expect(permissions.defaultMode).toBe('dontAsk')
    const pre = (settings.hooks as Record<string, unknown[]>).PreToolUse
    expect(pre).toHaveLength(2)
    expect(JSON.stringify(pre[0])).toContain('echo mine')
  })

  it('is a no-op the second time, even when the person added entries in between', () => {
    const first = mergeSettings({ permissions: { allow: ['Bash(ls)'] } }, managed(), null)
    const edited = structuredClone(first.settings) as { permissions: { allow: string[] } }
    edited.permissions.allow.push('Edit(/mine/**)')
    const again = mergeSettings(edited, managed(), manifestOf(first.manifest))
    expect(again.settings).toEqual(edited)
    expect(again.manifest).toEqual(first.manifest)
  })

  it("removes entries a previous deploy added and the new list no longer has, and never a person's own", () => {
    const first = mergeSettings(
      { permissions: { deny: ['Bash(git push:*)', 'Read(./mine)'] } },
      managed(),
      null,
    )
    // The person's own identical entry is not ours: it must survive the Tower dropping that rule.
    expect(first.manifest.deny).not.toContain('Bash(git push:*)')
    const next = mergeSettings(
      first.settings,
      managed({ deny: ['Edit(/.claude/**)', 'Edit(/x/**)'] }),
      manifestOf(first.manifest),
    )
    const deny = (next.settings.permissions as { deny: string[] }).deny
    expect(deny).toContain('Bash(git push:*)')
    expect(deny).toContain('Read(./mine)')
    expect(deny).toContain('Edit(/x/**)')
    expect(next.manifest.deny).toEqual(['Edit(/.claude/**)', 'Edit(/x/**)'])
    const dropped = mergeSettings(
      next.settings,
      managed({ deny: ['Edit(/.claude/**)'] }),
      manifestOf(next.manifest),
    )
    expect((dropped.settings.permissions as { deny: string[] }).deny).not.toContain('Edit(/x/**)')
  })

  it('replaces its own hook group in place instead of moving it', () => {
    const first = mergeSettings(null, managed(), null)
    const edited = structuredClone(first.settings) as { hooks: { PreToolUse: unknown[] } }
    edited.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo later' }] })
    const again = mergeSettings(edited, managed(), manifestOf(first.manifest))
    expect(again.settings).toEqual(edited)
    expect(first.manifest.hookCommands).toEqual([HOOK_COMMAND])
  })

  it('works from nothing and accepts an empty file', () => {
    expect(mergeSettings(null, managed(), null).settings.permissions).toBeDefined()
    expect(mergeSettings({}, managed(), null).settings.permissions).toBeDefined()
  })

  it('refuses a settings file that is not an object, or whose permissions are malformed', () => {
    expect(() => mergeSettings([], managed(), null)).toThrow(InvalidSettingsError)
    expect(() => mergeSettings('x', managed(), null)).toThrow(InvalidSettingsError)
    expect(() => mergeSettings({ permissions: { allow: 'Read' } }, managed(), null)).toThrow(
      InvalidSettingsError,
    )
    expect(() => mergeSettings({ hooks: { PreToolUse: {} } }, managed(), null)).toThrow(InvalidSettingsError)
  })

  it("switches off a disableAllHooks that would disable the Tower's hooks, and says so", () => {
    const { settings, warnings } = mergeSettings({ disableAllHooks: true }, managed(), null)
    expect(settings.disableAllHooks).toBe(false)
    expect(warnings.join(' ')).toMatch(/disableAllHooks was true/)
  })

  it('sets the default agent only when the person has not chosen another', () => {
    expect(mergeSettings({}, managed(), null).settings.agent).toBe('orchestrator')
    const kept = mergeSettings({ agent: 'mine' }, managed(), null)
    expect(kept.settings.agent).toBe('mine')
    expect(kept.warnings.join(' ')).toMatch(/default agent/)
    const first = mergeSettings({}, managed(), null)
    expect(mergeSettings(first.settings, managed(), manifestOf(first.manifest)).settings.agent).toBe(
      'orchestrator',
    )
  })
})

describe('planAgentFiles', () => {
  const agents = Object.values(
    compileClaudeCode({
      id: 'b',
      repositoryName: 'd',
      repositoryPath: '/r',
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
    } as Binding).agents,
  )

  it('writes new files, rewrites ones the Tower wrote, and refuses ones it did not', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'ct-merge-'))
    await mkdir(join(repo, '.claude', 'agents'), { recursive: true })
    await writeFile(join(repo, '.claude', 'agents', 'research.md'), 'mine')
    await writeFile(join(repo, '.claude', 'agents', 'planner.md'), 'ours')
    const previous: ManagedManifest = {
      schema: 1,
      settings: { allow: [], deny: [], hookCommands: [], agent: null },
      files: ['.claude/agents/planner.md'],
    }
    const plan = await planAgentFiles(repo, agents, previous)
    expect(plan.refuse).toEqual(['.claude/agents/research.md'])
    expect(plan.write).toContain('.claude/agents/planner.md')
    expect(plan.write).toContain('.claude/agents/implementer.md')
    expect(plan.write).not.toContain('.claude/agents/research.md')
  })
})
