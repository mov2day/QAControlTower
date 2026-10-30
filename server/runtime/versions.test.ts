import { describe, expect, it } from 'vitest'
import { MIN_CLAUDE_CODE_VERSION } from './claude-code/compile.js'
import { compareVersions, TESTED_VERSIONS, versionCheck } from './versions.js'

describe('version pinning', () => {
  it('compares dotted versions numerically', () => {
    expect(compareVersions('0.165.0', '0.99.9')).toBeGreaterThan(0)
    expect(compareVersions('1.18.23', '1.19.3')).toBeLessThan(0)
    expect(compareVersions('2.1.310', '2.1.310')).toBe(0)
  })

  it('accepts a tested version without comment', () => {
    expect(versionCheck('codex', '0.165.0')).toEqual({ status: 'tested', action: 'none', message: null })
  })

  it('refuses an untested Codex or Claude Code version and names both versions', () => {
    const codex = versionCheck('codex', '0.166.0')
    expect(codex).toMatchObject({ status: 'untested', action: 'refuse' })
    expect(codex.message).toMatch(/Codex 0\.166\.0 .*\(tested: 0\.165\.0\)/)
    expect(versionCheck('claude-code', '2.1.400').action).toBe('refuse')
  })

  it('only warns for an untested OpenCode version, so existing installations keep running', () => {
    const check = versionCheck('opencode', '1.19.3')
    expect(check).toMatchObject({ status: 'untested', action: 'warn' })
    expect(check.message).toMatch(/read as configured/)
  })

  it('refuses a version below the minimum even where untested versions only warn', () => {
    expect(versionCheck('claude-code', '2.1.114')).toMatchObject({
      status: 'below-minimum',
      action: 'refuse',
    })
  })

  it('treats an unreadable version as untested', () => {
    expect(versionCheck('codex', null)).toMatchObject({ status: 'unknown', action: 'refuse' })
    expect(versionCheck('opencode', null)).toMatchObject({ status: 'unknown', action: 'warn' })
  })

  it('keeps the Claude Code minimum in step with the compiler', () => {
    expect(TESTED_VERSIONS['claude-code'].minimum).toBe(MIN_CLAUDE_CODE_VERSION)
  })
})
