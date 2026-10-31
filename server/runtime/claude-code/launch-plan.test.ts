// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { claudeBinding } from '../../testing/claude-binding.js'
import { MODEL_OVERRIDE_VARIABLES } from '../env.js'
import { compileClaudeCode } from './compile.js'
import { HOOK_SCRIPT, launchPlan, MCP_SCRIPT, type LaunchInput, type LaunchPlan } from './launch-plan.js'
import { RUN_COMMAND_TOOL } from './tools.js'

const ROOT = '/tmp/claude-launch'

/** This machine's environment when a stage silently ran on another vendor (§14.1), plus its credentials. */
const PERSON_ENV: NodeJS.ProcessEnv = {
  PATH: '/usr/bin:/bin',
  HOME: '/Users/person',
  USER: 'person',
  ANTHROPIC_API_KEY: 'sk-ant-person',
  ANTHROPIC_AUTH_TOKEN: 'person-token',
  CLAUDE_CODE_OAUTH_TOKEN: 'person-login-token',
  ANTHROPIC_MODEL: 'other-vendor-model',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'other-vendor-model',
  ANTHROPIC_DEFAULT_OPUS_MODEL: 'other-vendor-model',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'other-vendor-model',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000',
  CLAUDE_CODE_SUBAGENT_MODEL: 'other-vendor-model',
}

const input = (overrides: Partial<LaunchInput> = {}): LaunchInput => ({
  binding: claudeBinding(ROOT),
  agentId: 'research',
  baseEnv: PERSON_ENV,
  socketPath: '/tmp/ct-x/s.sock',
  sessionId: '00000000-0000-4000-8000-000000000000',
  resume: false,
  commandRunner: true,
  node: '/usr/local/bin/node',
  ...overrides,
})

const plan = (overrides: Partial<LaunchInput> = {}): LaunchPlan => {
  const result = launchPlan(input(overrides))
  if ('refused' in result) throw new Error(result.refused)
  return result
}

const flag = (args: string[], name: string) => args[args.indexOf(name) + 1]

describe('launchPlan', () => {
  it('passes no credential and no model override; the login stays in the person’s keychain', () => {
    const { env, dropped } = plan()
    for (const name of [
      ...MODEL_OVERRIDE_VARIABLES,
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'CLAUDE_CODE_OAUTH_TOKEN',
    ]) {
      expect(env).not.toHaveProperty(name)
    }
    expect(env).toMatchObject({ PATH: '/usr/bin:/bin', HOME: '/Users/person', USER: 'person' })
    expect(JSON.stringify(env)).not.toMatch(/other-vendor-model|person-token|sk-ant/)
    expect(dropped).toContain('ANTHROPIC_API_KEY')
  })

  it('loads no setting source and only the Tower’s MCP config', () => {
    const { args } = plan()
    expect(flag(args, '--setting-sources')).toBe('')
    expect(args).toContain('--strict-mcp-config')
    expect(flag(args, '--output-format')).toBe('stream-json')
    expect(args).toContain('--include-hook-events')
    expect(flag(args, '--session-id')).toBe('00000000-0000-4000-8000-000000000000')
    expect(plan({ resume: true }).args).toContain('--resume')
  })

  it('runs the bound full model id on the stage agent', () => {
    const { args, agents, model } = plan({ model: 'claude-opus-5-5' })
    expect(model).toBe('claude-opus-5-5')
    expect(flag(args, '--model')).toBe('claude-opus-5-5')
    expect(flag(args, '--agent')).toBe('research')
    expect(agents.research.model).toBe('claude-opus-5-5')
  })

  it('refuses aliases and a missing model', () => {
    expect(launchPlan(input({ model: 'sonnet' }))).toEqual({
      refused: expect.stringMatching(/not a full Claude model id/),
    })
    expect(launchPlan(input({ binding: claudeBinding(ROOT, { defaultModel: '' }) }))).toEqual({
      refused: expect.stringMatching(/no model/),
    })
  })

  it('carries the compiled rules and Tower hooks that block when they fail', () => {
    const { args, settings, agents } = plan()
    const compiled = compileClaudeCode(claudeBinding(ROOT))
    expect(JSON.parse(flag(args, '--settings'))).toEqual(settings)
    expect(settings.permissions.deny).toEqual(compiled.settings.permissions.deny)
    expect(settings.permissions.defaultMode).toBe('dontAsk')
    for (const event of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure'] as const) {
      const [hook] = settings.hooks[event][0].hooks
      expect(hook.onFailure).toBe('block')
      expect(hook.command).toBe(`'/usr/local/bin/node' '${HOOK_SCRIPT}' '/tmp/ct-x/s.sock'`)
    }
    expect(Object.keys(agents).sort()).toEqual(['research', 'web-reader'])
    expect(agents.research.prompt).toBe(compiled.agents.research.prompt)
    expect(JSON.parse(flag(args, '--agents'))).toEqual(agents)
  })

  it('gives the Executer the Tower command server and no Bash anywhere', () => {
    const { args, agents, settings, mcpConfig, executes } = plan({ agentId: 'executer' })
    expect(executes).toBe(true)
    expect(flag(args, '--tools').split(',')).not.toContain('Bash')
    expect(agents.executer.tools).toContain(RUN_COMMAND_TOOL)
    expect(agents.executer.tools.some((tool) => tool.startsWith('Bash'))).toBe(false)
    expect(settings.permissions.allow.some((rule) => rule.startsWith('Bash'))).toBe(false)
    expect(settings.permissions.allow).toContain(RUN_COMMAND_TOOL)
    expect(mcpConfig.mcpServers).toEqual({
      tower: {
        type: 'stdio',
        command: '/usr/local/bin/node',
        args: [MCP_SCRIPT, '/tmp/ct-x/s.sock'],
        env: { PATH: '/usr/bin:/bin' },
      },
    })
  })

  it('refuses Execute without a command runner, saying why, and gives other stages no server', () => {
    expect(launchPlan(input({ agentId: 'executer', commandRunner: { unavailable: 'No sandbox.' } }))).toEqual(
      {
        refused: 'No sandbox.',
      },
    )
    expect(plan({ agentId: 'implementer' }).mcpConfig).toEqual({ mcpServers: {} })
  })
})
