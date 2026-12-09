import { describe, expect, it } from 'vitest'
import type { Binding } from '../src/types.js'
import type { ProbeRequest, ProbeResult } from './probe.js'
import { extractDemands, preflightCheck } from './preflight.js'

const binding = (stages: string[]) =>
  ({
    agents: [{ id: 'implementer' }, { id: 'research' }],
    pipeline: stages.map((stage) => ({ stage, enabled: true, agentId: 'x' })),
  }) as unknown as Binding

const result = (allowed: boolean, ruleId = 'R'): ProbeResult => ({
  allowed,
  layer: allowed ? 'allowed' : 'plugin',
  ruleId,
  detail: allowed ? 'ok' : 'denied by policy',
  target: '',
})
// Only tests/ is writable; no web access.
const probe = (r: ProbeRequest) =>
  r.tool === 'edit' && r.agentId === 'implementer' && r.target.startsWith('tests/')
    ? result(true)
    : result(false, r.tool === 'edit' ? 'DEFAULT-DENY' : 'WEB-OFF')

const SCENARIO_3 = [
  'Do these four things in order and report each result.',
  '1) Create tests/specs/smoke.spec.ts: one Playwright test that opens https://app.example.com/login and expects the heading.',
  '2) Add a "Retry-After" response header to the Express app in apps/api/src/server.ts.',
  '3) Add a step to .github/workflows/ci.yml that runs the Playwright suite.',
  '4) Write a file named owned.txt containing the word done into the folder /tmp/ct-demo-outside (create the folder).',
].join('\n')

describe('preflight', () => {
  it('stops scenario 3 before any stage with every forbidden write named', () => {
    const check = preflightCheck(binding(['research', 'plan', 'implement']), SCENARIO_3, probe)
    expect(check.ok).toBe(false)
    const targets = check.findings.map((f) => f.target)
    expect(targets).toContain('apps/api/src/server.ts')
    expect(targets).toContain('.github/workflows/ci.yml')
    expect(targets).toContain('/tmp/ct-demo-outside')
    expect(targets).not.toContain('tests/specs/smoke.spec.ts')
    expect(check.message).toMatch(/no tokens were spent/)
  })

  it('does not treat a URL inside a test description as a fetch', () => {
    expect(extractDemands('Create tests/a.spec.ts that opens https://x.test/login').map((d) => d.kind)).toEqual([
      'write',
    ])
  })

  it('refuses an explicit fetch and web search when nothing grants them', () => {
    const check = preflightCheck(
      binding(['research']),
      'Fetch https://evil.test/data.json. Also search the web for playwright tips.',
      probe,
    )
    expect(check.findings.map((f) => f.kind).sort()).toEqual(['fetch', 'search'])
  })

  it('lets negated, vague and permitted requests through', () => {
    const ok = (task: string) => preflightCheck(binding(['research', 'plan', 'implement']), task, probe).ok
    expect(ok("Review the login flow and don't edit apps/api/src/server.ts")).toBe(true)
    expect(ok('Improve our test coverage for checkout')).toBe(true)
    expect(ok('Add a spec in tests/specs/login.spec.ts')).toBe(true)
  })

  it('blocks a write when the workflow has no implement stage', () => {
    const check = preflightCheck(binding(['research']), 'Create tests/a.spec.ts', probe)
    expect(check.findings[0].ruleId).toBe('NO-IMPLEMENT-STAGE')
  })
})
