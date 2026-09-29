import { describe, expect, it } from 'vitest'
import { classifyChanges, matchGlob, toRepoPath } from './review-policy.js'

const policy = { assertionChanges: true, sensitivePaths: [] as string[] }
const patch = (...lines: string[]) => ['--- a/file', '+++ b/file', '@@ -1,3 +1,3 @@', ...lines].join('\n')

describe('classifyChanges', () => {
  it('flags an existing assertion that was rewritten', () => {
    const [flag] = classifyChanges(
      [{ file: 'tests/cart.spec.ts', patch: patch('-  expect(total).toBe(18)', '+  expect(total).toBe(20)') }],
      policy,
    )
    expect(flag).toMatchObject({ kind: 'assertion_changed', file: 'tests/cart.spec.ts' })
    expect(flag.detail).toContain('expect(total).toBe(18)')
  })

  it('flags a removed node:assert call', () => {
    const flags = classifyChanges(
      [{ file: 'src/cart.test.js', patch: patch('-  assert.equal(total([]), 0)') }],
      policy,
    )
    expect(flags).toHaveLength(1)
  })

  it('does not flag newly added assertions', () => {
    expect(
      classifyChanges([{ file: 'tests/cart.spec.ts', patch: patch('+  expect(total).toBe(18)') }], policy),
    ).toEqual([])
  })

  it('ignores assertion-like text removed from non-test files', () => {
    expect(classifyChanges([{ file: 'src/cart.js', patch: patch('-  assert(x)') }], policy)).toEqual([])
  })

  it('does not treat the --- file header as a removed line', () => {
    expect(classifyChanges([{ file: 'tests/a.test.ts', patch: '--- a/tests/expect.test.ts\n+++ b' }], policy)).toEqual([])
  })

  it('respects the assertionChanges switch', () => {
    expect(
      classifyChanges(
        [{ file: 'tests/cart.spec.ts', patch: patch('-  expect(a).toBe(1)') }],
        { assertionChanges: false, sensitivePaths: [] },
      ),
    ).toEqual([])
  })

  it('flags any change under a configured sensitive path', () => {
    const [flag] = classifyChanges(
      [{ file: 'src/checkout/pricing.ts', patch: patch('+const x = 1') }],
      { assertionChanges: true, sensitivePaths: ['src/checkout/**'] },
    )
    expect(flag).toMatchObject({ kind: 'sensitive_path_changed', file: 'src/checkout/pricing.ts' })
  })
})

describe('matchGlob', () => {
  it('matches ** across directories but * within one', () => {
    expect(matchGlob('src/checkout/**', 'src/checkout/a/b.ts')).toBe(true)
    expect(matchGlob('src/*', 'src/a/b.ts')).toBe(false)
  })
})

describe('toRepoPath', () => {
  it('relativises an absolute path to the repository with forward slashes', () => {
    const root = process.platform === 'win32' ? 'C:\\repo' : '/repo'
    const file = process.platform === 'win32' ? 'C:\\repo\\tests\\a.spec.ts' : '/repo/tests/a.spec.ts'
    expect(toRepoPath(root, file)).toBe('tests/a.spec.ts')
  })
})
