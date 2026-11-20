import { describe, expect, it } from 'vitest'
import { describeRule, folderGlob, isCatchAll } from './rules'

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
