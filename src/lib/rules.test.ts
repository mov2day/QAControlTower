import { describe, expect, it, vi } from 'vitest'
import { confirmPhrase, describeRule, folderGlob, isCatchAll } from './rules'

describe('isCatchAll', () => {
  it('spots patterns that allow everything, per kind', () => {
    for (const p of ['*', '**', '**/*', ' ** ']) expect(isCatchAll('edit', p)).toBe(true)
    expect(isCatchAll('edit', 'src/**')).toBe(false)
    expect(isCatchAll('bash', '*')).toBe(true)
    expect(isCatchAll('bash', 'npm *')).toBe(false)
    expect(isCatchAll('webfetch', 'https://*')).toBe(true)
    expect(isCatchAll('webfetch', 'https://staging.example.test/*')).toBe(false)
  })
})

describe('folderGlob', () => {
  it('writes the glob for a chosen folder', () => {
    expect(folderGlob('tests/generated')).toBe('tests/generated/**')
    expect(folderGlob('src/')).toBe('src/**')
    expect(folderGlob('')).toBe('**')
  })
})

describe('describeRule', () => {
  it('explains the rule that decided, in words', () => {
    expect(describeRule('DENY:infra/**')).toBe('a deny rule matches (infra/**)')
    expect(describeRule('ALLOW:tests/**')).toBe('an allow rule matches (tests/**)')
    expect(describeRule('DEFAULT-DENY')).toMatch(/no allow rule matches/)
    expect(describeRule('OPENCODE-EDIT')).toMatch(/OpenCode/)
    expect(describeRule('SKILL-NOT-SELECTED')).toBe('SKILL-NOT-SELECTED')
  })
})

describe('confirmPhrase', () => {
  it('proceeds only when the exact word is typed, ignoring case and spaces', () => {
    const ask = vi.fn()
    ask.mockReturnValueOnce(' everything ')
    expect(confirmPhrase('Allow all?', 'EVERYTHING', ask)).toBe(true)
    expect(ask.mock.calls[0][0]).toContain('Type EVERYTHING to continue.')
    ask.mockReturnValueOnce('yes')
    expect(confirmPhrase('Allow all?', 'EVERYTHING', ask)).toBe(false)
    ask.mockReturnValueOnce(null)
    expect(confirmPhrase('Allow all?', 'EVERYTHING', ask)).toBe(false)
  })
})
