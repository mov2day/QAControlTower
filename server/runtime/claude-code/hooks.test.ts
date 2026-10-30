// @vitest-environment node
import type { HookJSONOutput, PreToolUseHookInput } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { compilePluginPolicy, type PluginPolicy } from '../../policy.js'
import { claudeBinding } from '../../testing/claude-binding.js'
import { decisionHooks, type HookDenial } from './hooks.js'

const ROOT = '/tmp/claude-hooks'
const policy = compilePluginPolicy(claudeBinding(ROOT), 'http://127.0.0.1:9')

function harness(mainAgent: string, rules: PluginPolicy = policy) {
  const denials: HookDenial[] = []
  const hook = decisionHooks({ policy: rules, root: ROOT, mainAgent, onDenied: (d) => denials.push(d) })
    .PreToolUse![0].hooks[0]
  const call = (tool_name: string, tool_input: unknown, extra: Partial<PreToolUseHookInput> = {}) =>
    hook(
      {
        hook_event_name: 'PreToolUse',
        session_id: 's',
        transcript_path: '',
        cwd: ROOT,
        tool_name,
        tool_input,
        tool_use_id: `tu_${tool_name}`,
        ...extra,
      } as PreToolUseHookInput,
      `tu_${tool_name}`,
      { signal: new AbortController().signal },
    )
  return { denials, call }
}

const decisionOf = (output: HookJSONOutput) =>
  'hookSpecificOutput' in output && output.hookSpecificOutput?.hookEventName === 'PreToolUse'
    ? output.hookSpecificOutput.permissionDecision
    : undefined

describe('decision hooks', () => {
  it('lets an allowed edit through without overriding Claude Code’s own rules', async () => {
    const { call, denials } = harness('implementer')
    expect(await call('Edit', { file_path: `${ROOT}/src/a.ts` })).toEqual({})
    expect(denials).toEqual([])
  })

  it('denies an edit to .env and records the rule', async () => {
    const { call, denials } = harness('implementer')
    expect(decisionOf(await call('Write', { file_path: `${ROOT}/.env` }))).toBe('deny')
    expect(denials).toEqual([
      expect.objectContaining({
        toolUseId: 'tu_Write',
        tool: 'edit',
        target: '.env',
        agentId: 'implementer',
      }),
    ])
    expect(denials[0].ruleId).toBeTruthy()
  })

  it('decides a subagent call as that subagent', async () => {
    const { call, denials } = harness('research')
    expect(await call('WebFetch', { url: 'https://example.com' }, { agent_type: 'web-reader' })).toEqual({})
    expect(decisionOf(await call('WebFetch', { url: 'https://example.com' }))).toBe('deny')
    expect(denials.map((d) => [d.agentId, d.ruleId])).toEqual([['research', 'WEB-READER-ONLY']])
  })

  it('gates delegation under both tool names', async () => {
    const { call } = harness('research')
    expect(await call('Agent', { subagent_type: 'web-reader' })).toEqual({})
    expect(await call('Task', { subagent_type: 'web-reader' })).toEqual({})
    expect(decisionOf(await call('Agent', { subagent_type: 'implementer' }))).toBe('deny')
    expect(decisionOf(await call('Agent', { prompt: 'anything' }))).toBe('deny')
  })

  it('denies tools it does not know, and agents the policy does not name', async () => {
    const { call, denials } = harness('research')
    expect(decisionOf(await call('Monitor', {}))).toBe('deny')
    expect(
      decisionOf(await call('Read', { file_path: `${ROOT}/a` }, { agent_type: 'general-purpose' })),
    ).toBe('deny')
    expect(denials.map((d) => d.ruleId)).toEqual(['TOOL-UNKNOWN', 'AGENT-NOT-IN-POLICY'])
  })

  it('fails closed when the decision itself throws', async () => {
    const broken = { ...policy, agents: { research: { read: null } } } as unknown as PluginPolicy
    const { call, denials } = harness('research', broken)
    expect(decisionOf(await call('Read', { file_path: `${ROOT}/a.ts` }))).toBe('deny')
    expect(denials[0].ruleId).toBe('HOOK-FAILED-CLOSED')
  })

  it('denies every call during an emergency deny', async () => {
    const { call } = harness('implementer', { ...policy, orgDeny: { reason: 'incident', at: '' } })
    expect(decisionOf(await call('Read', { file_path: `${ROOT}/a.ts` }))).toBe('deny')
  })
})
