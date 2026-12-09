import { describe, expect, it } from 'vitest'
import type { LaunchContext, VerificationReport } from '../../src/types.js'
import { applyRuntimeChecks, DESCRIBED_RUNTIMES, runtimeView } from './runtime-checks.js'

const clean: VerificationReport = { ok: true, checkedAt: '', agents: [], problems: [] }
const launch = (runtime: LaunchContext['runtime'], version: string | null): LaunchContext => ({
  runtime,
  version,
  binary: null,
  platform: 'darwin',
  arch: 'arm64',
  launchPath: 'tower',
  cwd: '/repo',
  configHome: null,
  trust: 'not-applicable',
  at: '2026-10-30T00:00:00Z',
})
const here = { executors: ['tower-seatbelt'], platform: 'darwin' as const }

describe('runtime checks at publish', () => {
  it('passes a tested OpenCode with nothing required, and records the launch', () => {
    const report = applyRuntimeChecks(clean, { binding: {}, launch: launch('opencode', '1.18.23'), ...here })
    expect(report.ok).toBe(true)
    expect(report.problems).toEqual([])
    expect(report.warnings).toBeUndefined()
    expect(report.launch?.version).toBe('1.18.23')
  })

  it('only warns for an untested OpenCode', () => {
    const report = applyRuntimeChecks(clean, { binding: {}, launch: launch('opencode', '1.20.0'), ...here })
    expect(report.ok).toBe(true)
    expect(report.warnings?.[0]).toMatch(/OpenCode 1\.20\.0 has not been tested/)
  })

  it('preserves the manual Codex readback while checking the Tower runtime version', () => {
    const manual: LaunchContext = {
      ...launch('codex', '0.165.0'),
      launchPath: 'manual',
      trust: 'untrusted',
    }
    const report = applyRuntimeChecks(
      { ...clean, launch: manual },
      { binding: { runtime: 'codex' }, launch: launch('codex', '0.999.0'), ...here },
    )
    expect(report.launch).toEqual(manual)
    expect(report.ok).toBe(false)
    expect(report.problems.join(' ')).toContain('0.999.0')
  })

  it('fails an untested or unreadable Claude Code version', () => {
    const binding = { runtime: 'claude-code' as const }
    expect(applyRuntimeChecks(clean, { binding, launch: launch('claude-code', '2.1.400'), ...here }).ok).toBe(
      false,
    )
    const unknown = applyRuntimeChecks(clean, { binding, launch: null, ...here })
    expect(unknown.ok).toBe(false)
    expect(unknown.problems[0]).toMatch(/could not be read/)
    expect(unknown.launch).toBeUndefined()
  })

  it('fails an unmet required guarantee and keeps earlier problems', () => {
    const earlier = { ...clean, ok: false, problems: ['plugin did not load'] }
    const report = applyRuntimeChecks(earlier, {
      binding: { requiredGuarantees: ['G6'] },
      launch: launch('opencode', '1.18.23'),
      ...here,
    })
    expect(report.ok).toBe(false)
    expect(report.problems[0]).toBe('plugin did not load')
    expect(report.problems[1]).toMatch(/G6 .* proposed/)
  })

  it('does not turn a failed report into a passing one', () => {
    const failed = { ...clean, ok: false, problems: ['x'] }
    expect(
      applyRuntimeChecks(failed, { binding: {}, launch: launch('opencode', '1.18.23'), ...here }).ok,
    ).toBe(false)
  })
})

describe('runtime view', () => {
  it('describes OpenCode, Claude Code and Codex', () => {
    expect(DESCRIBED_RUNTIMES).toEqual(['opencode', 'claude-code', 'codex'])
  })

  it('lists every guarantee on both paths, capped on an unverified version', () => {
    const view = runtimeView('opencode', true, launch('opencode', '1.20.0'), 'darwin')
    expect(view.guarantees.tower).toHaveLength(11)
    expect(view.guarantees.manual).toHaveLength(11)
    const g3 = view.guarantees.tower.find((entry) => entry.id === 'G3')!
    expect(g3).toMatchObject({ level: 'configured', evidence: 'pnpm verify:run' })
    expect(g3.capped).toMatch(/1\.18\.23, 1\.19\.3 only/)
    expect(view.version?.status).toBe('untested')
  })

  it('reports no version check for a runtime without an adapter', () => {
    const view = runtimeView('codex', false, null)
    expect(view.version).toBeNull()
    expect(view.guarantees.manual.find((entry) => entry.id === 'G1')?.level).toBe('configured')
  })
})
