import { describe, expect, it } from 'vitest'
import { childEnvironment } from './env.js'

const base = {
  PATH: '/usr/bin',
  HOME: '/home/a',
  LANG: 'en_GB.UTF-8',
  LC_ALL: 'en_GB.UTF-8',
  ANTHROPIC_MODEL: 'gemini-3.1-pro-high',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'gemini-3.1-flash',
  CLAUDE_CODE_SUBAGENT_MODEL: 'gemini-3.1-pro-high',
  ANTHROPIC_API_KEY: 'sk-ant-secret-value',
  AWS_SECRET_ACCESS_KEY: 'aws-secret-value',
  CUSTOM_TOOL_HOME: '/opt/tool',
}

describe('child environment', () => {
  it('passes the base set and locale variables, nothing else by default', () => {
    const { env } = childEnvironment(base)
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/a', LANG: 'en_GB.UTF-8', LC_ALL: 'en_GB.UTF-8' })
  })

  it('drops model overrides and unknown secrets, and lists their names', () => {
    const { dropped } = childEnvironment(base)
    expect(dropped).toEqual([
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL',
      'ANTHROPIC_MODEL',
      'AWS_SECRET_ACCESS_KEY',
      'CLAUDE_CODE_SUBAGENT_MODEL',
      'CUSTOM_TOOL_HOME',
    ])
  })

  it('never reports a value, only names', () => {
    const { dropped } = childEnvironment(base)
    const text = JSON.stringify(dropped)
    for (const secret of ['sk-ant-secret-value', 'aws-secret-value', 'gemini'])
      expect(text).not.toContain(secret)
  })

  it('passes a variable allowed by name', () => {
    const { env } = childEnvironment(base, { allow: ['ANTHROPIC_API_KEY', 'CUSTOM_TOOL_HOME'] })
    expect(env.ANTHROPIC_API_KEY).toBe('sk-ant-secret-value')
    expect(env.CUSTOM_TOOL_HOME).toBe('/opt/tool')
  })

  it('never passes a model override, even when allowed or set', () => {
    const { env } = childEnvironment(base, {
      allow: ['ANTHROPIC_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL'],
      set: { ANTHROPIC_BASE_URL: 'http://localhost:8080' },
    })
    expect(env.ANTHROPIC_MODEL).toBeUndefined()
    expect(env.CLAUDE_CODE_SUBAGENT_MODEL).toBeUndefined()
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined()
  })

  it('lets values the Tower sets win', () => {
    const { env } = childEnvironment(base, { set: { HOME: '/tmp/stage-home', CT_STAGE: 'execute' } })
    expect(env.HOME).toBe('/tmp/stage-home')
    expect(env.CT_STAGE).toBe('execute')
  })

  it('skips variables that are present but undefined', () => {
    expect(childEnvironment({ PATH: undefined }).env).toEqual({})
  })
})
