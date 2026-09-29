import { describe, expect, it } from 'vitest'
import { assertSafeArguments } from './opencode-cli.js'

describe('assertSafeArguments', () => {
  it('accepts the arguments the Tower actually uses', () => {
    expect(() => assertSafeArguments(['debug', 'agent', 'implementer'])).not.toThrow()
    expect(() =>
      assertSafeArguments(['serve', '--port', '8799', '--hostname', '127.0.0.1']),
    ).not.toThrow()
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
