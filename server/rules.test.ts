import { describe, expect, it } from 'vitest'
import type { PatternPolicy } from '../src/types.js'
import { checkRules, covers, exampleFor, type CheckInput } from './rules.js'

const policy = (overrides: Partial<PatternPolicy> = {}): PatternPolicy => ({
  default: 'deny',
  allow: [],
  deny: [],
  ...overrides,
})

const FILES = [
  'src/cart/cart.js',
  'src/cart/pricing.js',
  'tests/generated/a.test.js',
  'tests/generated/b.test.js',
  'tests/unit/x.test.js',
  'docs/plans/p.md',
  'package.json',
  '.github/workflows/ci.yml',
]

const check = (overrides: Partial<CheckInput> & { policy: PatternPolicy }) =>
  checkRules({
    kind: 'edit',
    builtIn: ['.git/**', '.opencode/**'],
    baseline: [],
    organisation: [],
    files: FILES,
    ...overrides,
  })

const codes = (result: ReturnType<typeof check>) => result.findings.map((finding) => finding.code)

describe('exampleFor / covers', () => {
  it('turns a pattern into a concrete example and asks whether another pattern covers it', () => {
    expect(exampleFor('infra/**')).toBe('infra/x/y')
    expect(exampleFor('**/secrets/*.txt')).toBe('x/y/secrets/x.txt')
    expect(covers('edit', 'tests/**', 'tests/generated/**')).toBe(true)
    expect(covers('edit', 'tests/generated/**', 'tests/**')).toBe(false)
    expect(covers('edit', 'tests/**', 'tests/**')).toBe(false)
    expect(covers('bash', 'npm run *', 'npm run test:e2e*')).toBe(true)
  })
})

describe('rows and layers', () => {
  it('separates protected, baseline, organisation and the agent’s own rules, and locks all but the last', () => {
    const result = check({
      policy: policy({ allow: ['tests/**'], deny: ['.git/**', 'tests/**/*.snap'] }),
      baseline: ['migrations/**'],
      organisation: ['infra/**'],
    })
    const summary = result.rows.map(
      (row) => `${row.layer}:${row.effect}:${row.pattern}${row.locked ? ':locked' : ''}`,
    )
    expect(summary).toEqual([
      'builtin:deny:.git/**:locked',
      'baseline:deny:migrations/**:locked',
      'organisation:deny:infra/**:locked',
      'agent:allow:tests/**',
      'agent:deny:tests/**/*.snap',
    ])
  })

  it('counts the files each rule matches and keeps a sample', () => {
    const result = check({ policy: policy({ allow: ['tests/generated/**', 'docs/plans/**'] }) })
    const generated = result.rows.find((row) => row.pattern === 'tests/generated/**')!
    expect(generated.matches).toBe(2)
    expect(generated.sample).toEqual(['tests/generated/a.test.js', 'tests/generated/b.test.js'])
  })

  it('cannot count commands or URLs, or files when the repository cannot be listed', () => {
    expect(check({ kind: 'bash', policy: policy({ allow: ['npm test'] }) }).rows[0].matches).toBeNull()
    expect(check({ files: null, policy: policy({ allow: ['tests/**'] }) }).rows[0].matches).toBeNull()
  })
})

describe('findings', () => {
  it('asks for confirmation when a rule allows everything, or the mode is everything-except', () => {
    for (const pattern of ['**', '*', '**/*']) {
      expect(codes(check({ policy: policy({ allow: [pattern] }) }))).toContain('catch-all-allow')
    }
    expect(codes(check({ policy: policy({ default: 'allow' }) }))).toContain('blocklist-mode')
    expect(
      check({ policy: policy({ default: 'allow' }) }).findings.find((f) => f.code === 'blocklist-mode')
        ?.level,
    ).toBe('confirm')
    // Reading everything except secrets is the normal shape for read, so it is not flagged.
    expect(codes(check({ kind: 'read', policy: policy({ default: 'allow' }) }))).not.toContain(
      'blocklist-mode',
    )
    expect(codes(check({ kind: 'bash', policy: policy({ allow: ['*'] }) }))).toContain('catch-all-allow')
    expect(codes(check({ kind: 'webfetch', policy: policy({ allow: ['https://*'] }) }))).toContain(
      'catch-all-allow',
    )
  })

  it('warns that a single star does not cross folders', () => {
    const result = check({ policy: policy({ allow: ['src/*'] }) })
    expect(result.findings.find((f) => f.code === 'single-star')?.message).toContain('src/**')
    expect(codes(check({ policy: policy({ allow: ['src/**'] }) }))).not.toContain('single-star')
  })

  it('warns when an allow also reaches CI config or lockfiles, but not for a normal folder', () => {
    expect(codes(check({ policy: policy({ allow: ['.github/**'] }) }))).toContain('sensitive-allow')
    expect(
      check({ policy: policy({ allow: ['*.json'] }) }).findings.find((f) => f.code === 'sensitive-allow')
        ?.message,
    ).toContain('package.json')
    expect(codes(check({ policy: policy({ allow: ['tests/generated/**'] }) }))).not.toContain(
      'sensitive-allow',
    )
  })

  it('flags an allow that a protection, the baseline, the organisation or the agent’s own deny cancels', () => {
    const shadow = (extra: Partial<CheckInput> & { policy: PatternPolicy }) =>
      check(extra).rows.find((row) => row.effect === 'allow')?.shadowedBy
    expect(shadow({ policy: policy({ allow: ['.git/hooks/**'], deny: ['.git/**'] }) })).toEqual({
      layer: 'builtin',
      pattern: '.git/**',
    })
    expect(shadow({ policy: policy({ allow: ['infra/**'] }), organisation: ['infra/**'] })).toEqual({
      layer: 'organisation',
      pattern: 'infra/**',
    })
    expect(
      shadow({ policy: policy({ allow: ['migrations/2024/**'] }), baseline: ['migrations/**'] }),
    ).toEqual({ layer: 'baseline', pattern: 'migrations/**' })
    expect(shadow({ policy: policy({ allow: ['tests/**'], deny: ['tests/**'] }) })).toEqual({
      layer: 'agent',
      pattern: 'tests/**',
    })
    expect(codes(check({ policy: policy({ allow: ['infra/**'] }), organisation: ['infra/**'] }))).toContain(
      'shadowed',
    )
  })

  it('notes an allow that another allow already covers', () => {
    const result = check({ policy: policy({ allow: ['tests/**', 'tests/generated/**'] }) })
    expect(result.rows.find((row) => row.pattern === 'tests/generated/**')?.coveredBy).toBe('tests/**')
    expect(codes(result)).toContain('redundant')
  })

  it('says a rule matches nothing yet, without alarm, and only when files are known', () => {
    const result = check({ policy: policy({ allow: ['nowhere/**'] }) })
    expect(result.findings.find((f) => f.code === 'matches-nothing')).toMatchObject({
      level: 'info',
      pattern: 'nowhere/**',
    })
    expect(codes(check({ files: null, policy: policy({ allow: ['nowhere/**'] }) }))).not.toContain(
      'matches-nothing',
    )
  })

  it('catches malformed path patterns', () => {
    for (const pattern of ['/etc/**', '../outside/**', 'a\\b/**']) {
      expect(codes(check({ policy: policy({ allow: [pattern] }) }))).toContain('invalid-pattern')
    }
  })

  it('warns when the agent may edit something it cannot read', () => {
    const readPolicy = policy({ default: 'allow', deny: ['docs/**'] })
    const result = check({ policy: policy({ allow: ['docs/plans/**'] }), readPolicy })
    expect(codes(result)).toContain('edit-not-readable')
    expect(codes(check({ policy: policy({ allow: ['tests/**'] }), readPolicy }))).not.toContain(
      'edit-not-readable',
    )
  })

  it('warns about a command allow that starts with a wildcard', () => {
    expect(codes(check({ kind: 'bash', policy: policy({ allow: ['*test'] }) }))).toContain('leading-wildcard')
    expect(codes(check({ kind: 'bash', policy: policy({ allow: ['npm test*'] }) }))).not.toContain(
      'leading-wildcard',
    )
  })
})

describe('plain-language summary', () => {
  it('describes allowlists, empty lists and everything-except', () => {
    expect(check({ policy: policy({ allow: ['tests/generated/**'] }) }).summary).toBe(
      'Can edit 1 allowed pattern: tests/generated/**.',
    )
    expect(check({ policy: policy({ allow: ['a/**', 'b/**', 'c/**', 'd/**'] }) }).summary).toBe(
      'Can edit 4 allowed patterns: a/**, b/**, c/** and 1 more.',
    )
    expect(check({ policy: policy() }).summary).toBe('Cannot edit any files.')
    expect(check({ kind: 'bash', policy: policy() }).summary).toBe('Cannot run shell commands.')
    expect(check({ kind: 'webfetch', policy: policy() }).summary).toBe('No network access.')
    expect(
      check({ kind: 'read', policy: policy({ default: 'allow', deny: ['.git/**', '.opencode/**'] }) })
        .summary,
    ).toBe('Can read any file except 2 denied patterns.')
  })

  it('does not count an allow that a stronger rule cancels', () => {
    const result = check({ policy: policy({ allow: ['infra/**'] }), organisation: ['infra/**'] })
    expect(result.summary).toBe('Cannot edit any files.')
  })
})
