// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { Binding } from '../../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from '../catalog.js'
import { compilePluginPolicy } from '../policy.js'
import { decideToolCall, runAllowlistedCommand } from './decision.js'
import type { ExecResult, SandboxedExecutor } from './executor.js'

const ROOT = '/tmp/demo'
const binding = (overrides: Partial<Binding> = {}): Binding => {
  const agents = cloneBuiltInAgents()
  agents.find((agent) => agent.id === 'reviewer')!.model = 'other/model'
  return {
    id: 'bnd_decision',
    repositoryName: 'demo',
    repositoryPath: ROOT,
    status: 'published',
    policyVersion: 1,
    defaultModel: 'prov/model',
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
  }
}
const policy = compilePluginPolicy(binding(), 'http://127.0.0.1:9')

describe('decideToolCall', () => {
  it('lets the executer run an allowlisted command and refuses a push', () => {
    expect(decideToolCall(policy, 'executer', ROOT, { tool: 'shell', target: 'npm test' }).allowed).toBe(true)
    const push = decideToolCall(policy, 'executer', ROOT, { tool: 'shell', target: 'git push origin main' })
    expect(push.allowed).toBe(false)
    expect(push.ruleId).toBeTruthy()
  })

  it('refuses edits by a read-only agent and edits outside the repository', () => {
    expect(
      decideToolCall(policy, 'research', ROOT, { tool: 'edit', target: `${ROOT}/src/a.ts` }).allowed,
    ).toBe(false)
    const outside = decideToolCall(policy, 'implementer', ROOT, { tool: 'edit', target: '/etc/passwd' })
    expect(outside).toMatchObject({ allowed: false, ruleId: 'PATH-OUTSIDE-REPOSITORY' })
  })

  it('refuses reading a hard-denied secret', () => {
    expect(decideToolCall(policy, 'research', ROOT, { tool: 'read', target: `${ROOT}/.env` }).allowed).toBe(
      false,
    )
    expect(
      decideToolCall(policy, 'research', ROOT, { tool: 'read', target: `${ROOT}/src/a.ts` }).allowed,
    ).toBe(true)
  })

  it('keeps the web for the quarantined reader only', () => {
    const fetch = decideToolCall(policy, 'research', ROOT, { tool: 'fetch', target: 'https://example.com' })
    expect(fetch).toMatchObject({ allowed: false, ruleId: 'WEB-READER-ONLY' })
  })

  it('refuses an MCP tool the agent was not granted', () => {
    const call = decideToolCall(policy, 'implementer', ROOT, { tool: 'mcp', target: 'docs_publish' })
    expect(call).toMatchObject({ allowed: false, ruleId: 'MCP-READER-ONLY' })
  })

  it('does not judge an MCP call named like a built-in tool as that tool', () => {
    const call = decideToolCall(policy, 'executer', ROOT, { tool: 'mcp', target: 'bash' })
    expect(call).toMatchObject({ allowed: false, ruleId: 'MCP-NAME-RESERVED' })
  })

  it('refuses an agent the policy does not name', () => {
    expect(decideToolCall(policy, 'build', ROOT, { tool: 'read', target: `${ROOT}/a` })).toMatchObject({
      allowed: false,
      ruleId: 'AGENT-NOT-IN-POLICY',
    })
  })

  it('refuses everything under a revocation or an emergency deny', () => {
    const revoked = { ...policy, revoked: true }
    expect(decideToolCall(revoked, 'executer', ROOT, { tool: 'shell', target: 'npm test' }).ruleId).toBe(
      'POLICY-REVOKED',
    )
    const denied = { ...policy, orgDeny: { reason: 'incident', at: '' } }
    expect(decideToolCall(denied, 'executer', ROOT, { tool: 'shell', target: 'npm test' })).toMatchObject({
      allowed: false,
      ruleId: 'ORG-DENY',
    })
  })
})

describe('runAllowlistedCommand', () => {
  const ok: ExecResult = {
    exitCode: 0,
    signal: null,
    stdout: 'ok',
    stderr: '',
    durationMs: 1,
    timedOut: false,
    truncated: false,
    executor: 'tower-seatbelt',
  }
  const spy = (): SandboxedExecutor & { run: ReturnType<typeof vi.fn> } => ({
    id: 'tower-seatbelt',
    run: vi.fn(async () => ok),
  })
  const request = (executor: SandboxedExecutor, argv: string[]) => ({
    policy,
    agentId: 'executer',
    root: ROOT,
    executor,
    argv,
    sandbox: { writableRoots: [], deniedReads: [], network: false },
    env: { PATH: '/usr/bin:/bin' },
    timeoutMs: 1000,
    outputCap: 1000,
  })

  it('never starts a refused command', async () => {
    const executor = spy()
    const { decision, result } = await runAllowlistedCommand(request(executor, ['git', 'push']))
    expect(decision.allowed).toBe(false)
    expect(result).toBeNull()
    expect(executor.run).not.toHaveBeenCalled()
  })

  it('runs an allowed command under the stage sandbox', async () => {
    const executor = spy()
    const { decision, result } = await runAllowlistedCommand(request(executor, ['npm', 'test']))
    expect(decision.allowed).toBe(true)
    expect(result?.exitCode).toBe(0)
    expect(executor.run).toHaveBeenCalledWith(
      expect.objectContaining({
        argv: ['npm', 'test'],
        cwd: ROOT,
        sandbox: expect.objectContaining({ network: false }),
      }),
    )
  })
})
