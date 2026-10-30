// @vitest-environment node
import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { claudeBinding } from '../../testing/claude-binding.js'
import { MODEL_OVERRIDE_VARIABLES } from '../env.js'
import { compileClaudeCode } from './compile.js'
import { stageOptions, type StageInput } from './options.js'
import { RUN_COMMAND_TOOL } from './tools.js'

const ROOT = '/tmp/claude-options'

/** What this machine's environment looked like when a stage silently ran on another vendor (§14.1). */
const REMAPPED_ENV: NodeJS.ProcessEnv = {
  PATH: '/usr/bin:/bin',
  HOME: '/Users/person',
  ANTHROPIC_API_KEY: 'sk-ant-test',
  ANTHROPIC_MODEL: 'other-vendor-model',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'other-vendor-model',
  ANTHROPIC_DEFAULT_OPUS_MODEL: 'other-vendor-model',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'other-vendor-model',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000',
  CLAUDE_CODE_SUBAGENT_MODEL: 'other-vendor-model',
  CLAUDE_CODE_OAUTH_TOKEN: 'person-login-token',
  ANTHROPIC_AUTH_TOKEN: 'person-token',
  CLAUDE_CONFIG_DIR: '/Users/person/.claude',
}

const server = createSdkMcpServer({ name: 'tower', tools: [] })

const input = (overrides: Partial<StageInput> = {}): StageInput => ({
  binding: claudeBinding(ROOT),
  agentId: 'research',
  root: ROOT,
  baseEnv: REMAPPED_ENV,
  configDir: '/tmp/tower-claude-config',
  hooks: {},
  commandServer: server,
  ...overrides,
})

const built = (overrides: Partial<StageInput> = {}) => {
  const result = stageOptions(input(overrides))
  if ('refused' in result) throw new Error(result.refused)
  return result
}

describe('stageOptions', () => {
  it("starts isolated from the person's settings, login and model remaps", () => {
    const { options, dropped } = built()
    expect(options.settingSources).toEqual([])
    expect(options.strictMcpConfig).toBe(true)
    for (const name of [...MODEL_OVERRIDE_VARIABLES, 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN']) {
      expect(options.env).not.toHaveProperty(name)
    }
    expect(options.env?.CLAUDE_CONFIG_DIR).toBe('/tmp/tower-claude-config')
    expect(options.env?.ANTHROPIC_API_KEY).toBe('sk-ant-test')
    expect(dropped).toContain('ANTHROPIC_DEFAULT_SONNET_MODEL')
    expect(JSON.stringify(options.env)).not.toContain('other-vendor-model')
  })

  it('runs the bound full model id on the stage agent', () => {
    const { options, model } = built({ model: 'claude-opus-5-5' })
    expect(model).toBe('claude-opus-5-5')
    expect(options.model).toBe('claude-opus-5-5')
    expect(options.agent).toBe('research')
    expect(options.agents?.research.model).toBe('claude-opus-5-5')
    expect(built().model).toBe('claude-sonnet-5-5')
  })

  it('refuses aliases, a missing model and a missing API key', () => {
    expect(stageOptions(input({ model: 'sonnet' }))).toEqual({
      refused: expect.stringMatching(/not a full Claude model id/),
    })
    const noModel = claudeBinding(ROOT, { defaultModel: '' })
    expect(stageOptions(input({ binding: noModel }))).toEqual({ refused: expect.stringMatching(/no model/) })
    const { ANTHROPIC_API_KEY: _key, ...withoutKey } = REMAPPED_ENV
    expect(stageOptions(input({ baseEnv: withoutKey }))).toEqual({
      refused: expect.stringMatching(/need ANTHROPIC_API_KEY/),
    })
  })

  it('uses the compiled agents, with the stage agent and its delegates only', () => {
    const { options } = built()
    const compiled = compileClaudeCode(claudeBinding(ROOT))
    expect(Object.keys(options.agents ?? {}).sort()).toEqual(['research', 'web-reader'])
    expect(options.agents?.research.prompt).toBe(compiled.agents.research.prompt)
    expect(options.agents?.research.tools).toEqual(compiled.agents.research.tools)
    expect(options.settings).toEqual({ permissions: { deny: compiled.settings.permissions.deny } })
    expect(options.permissionMode).toBe('dontAsk')
  })

  it('gives the Executer run_command and no Bash anywhere', () => {
    const { options, executes } = built({ agentId: 'executer' })
    expect(executes).toBe(true)
    const tools = options.tools as string[]
    expect(tools).not.toContain('Bash')
    expect(options.agents?.executer.tools).toContain(RUN_COMMAND_TOOL)
    expect(options.agents?.executer.tools?.some((tool) => tool.startsWith('Bash'))).toBe(false)
    expect(options.allowedTools?.some((rule) => rule.startsWith('Bash'))).toBe(false)
    expect(options.allowedTools).toContain(RUN_COMMAND_TOOL)
    expect(Object.keys(options.mcpServers ?? {})).toEqual(['tower'])
  })

  it('refuses Execute without a sandboxed executor, saying why, and never offers Bash instead', () => {
    expect(
      stageOptions(
        input({ agentId: 'executer', commandServer: null, commandUnavailable: 'No sandbox here.' }),
      ),
    ).toEqual({ refused: 'No sandbox here.' })
  })

  it('gives other stages no Tower command server', () => {
    expect(built({ agentId: 'implementer' }).options.mcpServers).toEqual({})
  })
})
