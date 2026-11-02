import { describe, expect, it } from 'vitest'
import { assertSafeArguments, openCodeEnvironment } from './opencode-cli.js'

describe('OpenCode launch environment', () => {
  it('keeps ordinary paths while dropping inherited credentials and provider overrides', () => {
    const env = openCodeEnvironment({
      PATH: '/bin',
      HOME: '/home/test',
      XDG_DATA_HOME: '/data',
      OPENAI_API_KEY: 'fake-key',
      ANTHROPIC_API_KEY: 'fake-key',
      ANTHROPIC_MODEL: 'override',
      OPENCODE_CONFIG: '/unexpected/config',
      AWS_SECRET_ACCESS_KEY: 'fake-key',
    })
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/test', XDG_DATA_HOME: '/data' })
  })
})

describe('assertSafeArguments', () => {
  it('accepts the arguments the Tower actually uses', () => {
    expect(() => assertSafeArguments(['debug', 'agent', 'implementer'])).not.toThrow()
    expect(() => assertSafeArguments(['serve', '--port', '8799', '--hostname', '127.0.0.1'])).not.toThrow()
  })

  it.each([
    'research & calc',
    'research && shutdown',
    'research | whoami',
    'research; rm -rf /',
    'research$(id)',
    'research`id`',
    'research>out.txt',
  ])('rejects %s because the shell would not escape it', (argument) => {
    expect(() => assertSafeArguments(['debug', 'agent', argument])).toThrow(/unsafe argument/)
  })
})
