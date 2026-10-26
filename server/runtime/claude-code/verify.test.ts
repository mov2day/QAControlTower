// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { Binding } from '../../../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from '../../catalog.js'
import { compileClaudeCode, MIN_CLAUDE_CODE_VERSION, type ClaudeCodeConfig } from './compile.js'
import { claudeCodeVersion, compareVersions, verifyClaudeCode } from './verify.js'

const binding = (overrides: Partial<Binding> = {}): Binding => {
  const agents = cloneBuiltInAgents()
  agents.find((agent) => agent.id === 'reviewer')!.model = 'claude-haiku-5-5'
  return {
    id: 'bnd_v',
    repositoryName: 'demo',
    repositoryPath: '/tmp/demo',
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

const ready = { installed: true }
const verify = (
  b: Binding,
  config: ClaudeCodeConfig = compileClaudeCode(b),
  installed: string | null = '2.1.310',
) => verifyClaudeCode(b, config, installed, ready)

describe('versions', () => {
  it('compares dotted versions numerically', () => {
    expect(compareVersions('2.1.310', '2.1.114')).toBeGreaterThan(0)
    expect(compareVersions('2.1.9', '2.1.10')).toBeLessThan(0)
    expect(compareVersions('2.1.310', '2.1.310')).toBe(0)
  })

  it('reads the version out of `claude --version` output', async () => {
    expect(
      await claudeCodeVersion(process.cwd(), process.execPath, [
        '-e',
        "console.log('2.1.310 (Claude Code)')",
      ]),
    ).toBe('2.1.310')
    expect(
      await claudeCodeVersion(process.cwd(), process.execPath, ['-e', "console.log('nothing')"]),
    ).toBeNull()
    expect(await claudeCodeVersion(process.cwd(), '/definitely/not/a/binary', [])).toBeNull()
  })
})

describe('verifyClaudeCode', () => {
  it('passes a valid configuration and says it was checked statically, not read back', () => {
    const report = verify(binding())
    expect(report.problems).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.mode).toBe('static')
    const research = report.agents.find((agent) => agent.agentId === 'research')!
    expect(research.tools.Read).toBe(true)
    expect(research.rules).toEqual([])
  })

  it('refuses when Claude Code is missing or older than the supported version', () => {
    expect(verify(binding(), undefined, null).problems.join()).toMatch(/not found/)
    const old = verify(binding(), undefined, '2.1.114')
    expect(old.ok).toBe(false)
    expect(old.problems.join()).toContain(MIN_CLAUDE_CODE_VERSION)
  })

  it('blocks a model Claude Code cannot run', () => {
    const b = binding()
    b.agents.find((agent) => agent.id === 'planner')!.model = 'openai/gpt-5.6'
    const report = verify(b)
    expect(report.ok).toBe(false)
    expect(report.problems.join()).toMatch(/planner.*openai\/gpt-5\.6.*Claude models only/)
  })

  it('blocks a reviewer on the same model as a stage it reviews', () => {
    const b = binding()
    b.agents.find((agent) => agent.id === 'reviewer')!.model = 'claude-sonnet-5-5'
    expect(verify(b).problems.join()).toMatch(/same model as the research stage/)
  })

  it('blocks an agent with no tools, an unknown tool, a bad id, or a hook that does not fail closed', () => {
    const config = compileClaudeCode(binding())
    config.agents.research.tools = []
    config.agents.planner.tools = [...config.agents.planner.tools, 'Frobnicate']
    config.agents['Bad_Id'] = { ...config.agents.research, id: 'Bad_Id', tools: ['Read'] }
    ;(config.settings.hooks.PreToolUse[0].hooks[0] as { onFailure: string }).onFailure = 'allow'
    const problems = verify(binding(), config).problems.join('\n')
    expect(problems).toMatch(/research.*zero tools/)
    expect(problems).toMatch(/planner.*Frobnicate/)
    expect(problems).toMatch(/Bad_Id.*id/)
    expect(problems).toMatch(/PreToolUse.*fail closed/)
  })

  it('reports what the compiler could not express', () => {
    const config = compileClaudeCode(binding())
    config.warnings.push('implementer: the fetch pattern "x" has no host, so it was not allowed.')
    expect(verify(binding(), config).problems.join()).toMatch(/has no host/)
  })

  it('does not let the binding run until the enforcement hook is installed', () => {
    const b = binding()
    const report = verifyClaudeCode(b, compileClaudeCode(b), '2.1.310', { installed: false })
    expect(report.ok).toBe(false)
    expect(report.problems.join()).toMatch(/enforcement hook is not installed/)
  })

  it('warns, without blocking, about tool names not confirmed on a live install, and about delegation the hook decides', () => {
    const report = verify(binding())
    expect(report.warnings?.join('\n')).toMatch(/Glob|Grep/)
    expect(report.warnings?.join('\n')).toMatch(/research.*Agent.*hook/)
  })
})
