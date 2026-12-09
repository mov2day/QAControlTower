import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { categoryOf, fingerprintOf, identityOf, isFailing, parseReport, IngestionError } from './index.js'

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8')

describe('Playwright adapter (checked against a real 1.63 report)', () => {
  const report = parseReport('playwright', fixture('playwright-1.63.json'))
  const by = (name: string, project = 'api') =>
    report.tests.filter((t) => t.name === name && t.project === project)

  it('reads the version and every result of every retry, in both projects', () => {
    expect(report).toMatchObject({
      framework: 'playwright',
      format: 'playwright',
      formatVersion: '1.63.0',
      warnings: [],
    })
    expect(report.startedAt).toMatch(/^2026-/)
    expect(report.tests).toHaveLength(26)
    expect(by('applies a discount').map((t) => [t.retry, t.status])).toEqual([
      [0, 'failed'],
      [1, 'failed'],
      [2, 'failed'],
    ])
    expect(by('flaky one').map((t) => [t.retry, t.status])).toEqual([
      [0, 'failed'],
      [1, 'passed'],
    ])
    expect(by('is skipped')[0].status).toBe('skipped')
    expect(by('adds two items', 'second')[0]).toMatchObject({ status: 'passed', project: 'second' })
  })

  it('builds the suite path from describe blocks and keeps the file', () => {
    const first = by('adds two items')[0]
    expect(first.suite).toBe('cart totals')
    expect(first.file).toBe('cart.spec.ts')
  })

  it('classifies from the error text alone: assertions, environment, and a timeout it will not explain', () => {
    const discount = by('applies a discount')[0]
    expect(discount.errorKind).toBe('assertion')
    expect(discount.errorMessage).toContain('expect(received).toBe(expected)')
    expect(discount.errorMessage).not.toContain('\u001b')
    expect(categoryOf(discount)).toBe('test_assertion')

    const refused = by('connection refused')[0]
    expect(refused.errorKind).toBe('error')
    expect(categoryOf(refused)).toBe('test_environment')

    const timeout = by('times out')[0]
    expect(timeout.status).toBe('timedOut')
    expect(categoryOf(timeout)).toBe('unknown')
    expect(isFailing(by('is skipped')[0].status)).toBe(false)
  })

  it('records attachments by reference, inline body or path, and never opens a path', () => {
    const attachments = by('applies a discount')[0].attachments
    expect(attachments.map((a) => a.name)).toEqual(['note', 'error-context'])
    expect(attachments[0]).toMatchObject({
      contentType: 'text/plain',
      inlineBase64: 'ZGlzY291bnQgcnVsZSBhcHBsaWVk',
    })
    expect(attachments[1].path).toMatch(/^\/work\/out\/t\d+\/error-context\.md$/)
  })

  it('rejects something that is not a Playwright report, and warns about an old or unstated version', () => {
    expect(() => parseReport('playwright', '{"hello":1}')).toThrow(/Unsupported Playwright report/)
    expect(() => parseReport('playwright', 'not json')).toThrow(/not valid JSON/)
    const old = JSON.parse(fixture('playwright-1.63.json'))
    old.config.version = '1.12.3'
    expect(parseReport('playwright', JSON.stringify(old)).warnings[0]).toMatch(/older than/)
    delete old.config.version
    expect(parseReport('playwright', JSON.stringify(old)).warnings[0]).toMatch(/does not state/)
  })

  it('refuses a test entry without results instead of guessing', () => {
    const broken = JSON.parse(fixture('playwright-1.63.json'))
    broken.suites[0].suites[0].specs[0].tests[0] = { projectName: 'x' }
    expect(() => parseReport('playwright', JSON.stringify(broken))).toThrow(/no "results"/)
  })
})

describe('JUnit adapter on Karate (Gradle) and Maestro reports', () => {
  it('reads a Karate scenario failure with its status mismatch', () => {
    const report = parseReport('junit', fixture('junit-karate-gradle.xml'))
    expect(report.tests.map((t) => [t.name, t.status])).toEqual([
      ['[1:5] lists users', 'passed'],
      ['[1:12] creates a user', 'passed'],
      ['[1:20] returns 404 for a missing user', 'failed'],
    ])
    expect(report.tests[2].errorMessage).toContain('status code was: 500, expected: 404')
  })

  it('reads a Maestro flow failure', () => {
    const report = parseReport('junit', fixture('junit-maestro.xml'))
    expect(report.tests.map((t) => [t.name, t.status])).toEqual([
      ['login', 'passed'],
      ['checkout', 'failed'],
    ])
    expect(report.tests[1].errorMessage).toContain('Order confirmed')
  })
})

describe('JUnit adapter', () => {
  const report = parseReport('junit', fixture('junit-basic.xml'))

  it('maps passes, failures, errors and skips using JUnit’s own vocabulary', () => {
    expect(report.tests.map((t) => [t.name, t.status, t.errorKind])).toEqual([
      ['adds items', 'passed', 'unknown'],
      ['applies discount', 'failed', 'assertion'],
      ['loads catalogue', 'errored', 'error'],
      ['not ready', 'skipped', 'unknown'],
      ['mystery', 'errored', 'error'],
    ])
    expect(report.tests[1]).toMatchObject({ suite: 'shop.CartTest', durationMs: 500 })
    expect(report.tests[1].errorMessage).toBe('expected:<95> but was:<90>')
    expect(report.startedAt).toBe('2026-01-01T10:00:00.000Z')
    expect(categoryOf(report.tests[2])).toBe('test_environment')
    expect(categoryOf(report.tests[4])).toBe('unknown')
  })

  it('keeps stdout, and finds attachment paths without opening them', () => {
    expect(report.tests[1].attachments).toEqual([
      { name: 'discount.png', contentType: null, role: null, path: 'screenshots/discount.png' },
    ])
    expect(report.tests[1].stdout).toContain('step one')
  })

  it('keeps earlier tries as separate retries, in order, with the final outcome last', () => {
    const flaky = parseReport('junit', fixture('junit-surefire-reruns.xml')).tests
    expect(flaky.filter((t) => t.name === 'sometimes fails').map((t) => [t.retry, t.status])).toEqual([
      [0, 'failed'],
      [1, 'failed'],
      [2, 'passed'],
    ])
    expect(flaky.filter((t) => t.name === 'always fails').map((t) => [t.retry, t.status])).toEqual([
      [0, 'failed'],
      [1, 'failed'],
    ])
  })

  it('refuses a document with an entity declaration, and anything that is not a test report', () => {
    expect(() => parseReport('junit', fixture('junit-xxe.xml'))).toThrow(IngestionError)
    expect(() => parseReport('junit', fixture('junit-xxe.xml'))).toThrow(/DOCTYPE/)
    expect(() => parseReport('junit', '<html/>')).toThrow(/Unsupported XML root/)
    expect(() => parseReport('junit', '<testsuite><testcase/></testsuite>')).toThrow(/no name/)
    expect(parseReport('junit', '<testsuites/>').warnings[0]).toMatch(/no test cases/)
    expect(
      parseReport('junit', '<testsuite timestamp="2026-01-01T10:00:00"><testcase name="a"/></testsuite>')
        .startedAt,
    ).toBeNull()
  })
})

describe('generic adapter', () => {
  const body = (tests: unknown[]) => JSON.stringify({ schema: 1, framework: 'my-runner', tests })

  it('accepts the versioned format and classifies from declared or inferred kinds', () => {
    const report = parseReport(
      'generic',
      body([
        { suite: 's', name: 'a', status: 'passed', durationMs: 5 },
        { suite: 's', name: 'b', status: 'failed', error: { message: 'expect(x).toBe(y)' } },
        { suite: 's', name: 'c', status: 'failed', error: { message: 'oops', kind: 'assertion' } },
        {
          name: 'd',
          status: 'errored',
          error: { message: 'ECONNREFUSED' },
          attachments: [{ name: 'shot', sha256: 'a'.repeat(64) }],
        },
      ]),
    )
    expect(report.tests.map((t) => t.errorKind)).toEqual(['unknown', 'assertion', 'assertion', 'error'])
    expect(report.tests[3].attachments[0]).toMatchObject({ name: 'shot', sha256: 'a'.repeat(64) })
    expect(report.formatVersion).toBe('1')
  })

  it.each([
    ['an unknown status', [{ name: 'a', status: 'weird' }]],
    ['a missing name', [{ status: 'passed' }]],
    ['a negative duration', [{ name: 'a', status: 'passed', durationMs: -1 }]],
    ['a non-hex hash', [{ name: 'a', status: 'passed', attachments: [{ name: 'x', sha256: 'zz' }] }]],
  ])('rejects %s', (_label, tests) => {
    expect(() => parseReport('generic', body(tests))).toThrow(/Invalid generic report/)
  })

  it('rejects the wrong schema version and too many tests', () => {
    expect(() => parseReport('generic', JSON.stringify({ schema: 2, framework: 'x', tests: [] }))).toThrow(
      /schema/,
    )
    const many = Array.from({ length: 50_001 }, (_, i) => ({ name: `t${i}`, status: 'passed' }))
    expect(() => parseReport('generic', body(many))).toThrow(/Invalid generic report/)
  })

  it('truncates very long messages instead of storing them whole', () => {
    const report = parseReport(
      'generic',
      body([{ name: 'a', status: 'failed', error: { message: 'x'.repeat(50_000) } }]),
    )
    expect(report.tests[0].errorMessage!.length).toBeLessThan(8_100)
    expect(report.tests[0].errorMessage).toContain('[truncated]')
  })
})

describe('fingerprints and identity', () => {
  const base = {
    project: 'api',
    suite: 'cart',
    name: 'applies discount',
    message: 'Expected: 95\nReceived: 90',
  }

  it('group similar failures and ignore numbers, ids and paths', () => {
    const a = fingerprintOf('bnd_1', 'test_assertion', {
      ...base,
      message: 'expect(90).toBe(95) at /home/a/cart.spec.ts:9:23',
    })
    const b = fingerprintOf('bnd_1', 'test_assertion', {
      ...base,
      message: 'expect(91).toBe(96) at /tmp/b/cart.spec.ts:10:4',
    })
    expect(a).toBe(b)
  })

  it('separate scopes, categories, tests and different messages', () => {
    const a = fingerprintOf('bnd_1', 'test_assertion', base)
    expect(fingerprintOf('bnd_2', 'test_assertion', base)).not.toBe(a)
    expect(fingerprintOf('bnd_1', 'unknown', base)).not.toBe(a)
    expect(fingerprintOf('bnd_1', 'test_assertion', { ...base, name: 'other' })).not.toBe(a)
    expect(
      fingerprintOf('bnd_1', 'test_assertion', { ...base, message: 'Timed out waiting for selector' }),
    ).not.toBe(a)
  })

  it('identity is stable across retries and differs by project and parameters', () => {
    const id = (over = {}) => identityOf({ project: 'api', suite: 's', name: 'n', parameters: null, ...over })
    expect(id()).toBe(id())
    expect(id({ project: 'second' })).not.toBe(id())
    expect(id({ parameters: { a: '1' } })).not.toBe(id())
    expect(id({ parameters: { b: '2', a: '1' } })).toBe(id({ parameters: { a: '1', b: '2' } }))
  })
})
