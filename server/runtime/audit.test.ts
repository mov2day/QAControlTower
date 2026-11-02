import { describe, expect, it } from 'vitest'
import type { Binding, LaunchContext } from '../../src/types.js'
import { runtimePublishAudit } from './audit.js'

const launch = (trust: LaunchContext['trust'], overrides: Partial<LaunchContext> = {}): LaunchContext => ({
  runtime: 'codex',
  version: '0.165.0',
  binary: 'codex',
  platform: 'darwin',
  arch: 'arm64',
  launchPath: 'manual',
  cwd: '/repo',
  configHome: '/tower/codex-home',
  trust,
  at: '2026-11-02',
  ...overrides,
})
const binding = (before?: LaunchContext): Binding =>
  ({
    id: 'binding',
    repositoryName: 'demo',
    runtime: 'codex',
    lastDeployment: before ? { verification: { launch: before } } : null,
  }) as Binding
const tower = launch('not-applicable', { launchPath: 'tower' })

describe('publish-time runtime audit', () => {
  it('records refused Tower versions without claiming the files were not written', () => {
    const events = runtimePublishAudit(
      binding(),
      launch('untrusted'),
      { ...tower, version: '0.999.0' },
      'owner',
      2,
    )
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      kind: 'runtime-version',
      actor: 'owner',
      bindingId: 'binding',
      policyVersion: 2,
    })
    expect(events[0].detail).toContain('files may already have been written')
  })

  it('records trust changes only between comparable Tower-home observations', () => {
    const events = runtimePublishAudit(binding(launch('trusted')), launch('untrusted'), tower, 'owner', 3)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: 'trust-change', policyVersion: 3 })
    expect(events[0].detail).toContain('Personal Codex sessions may use a different home')
    expect(runtimePublishAudit(binding(), launch('untrusted'), tower, 'owner', 3)).toEqual([])
    expect(runtimePublishAudit(binding(launch('trusted')), launch('trusted'), tower, 'owner', 3)).toEqual([])
    expect(runtimePublishAudit(binding(launch('unknown')), launch('trusted'), tower, 'owner', 3)).toEqual([])
    expect(
      runtimePublishAudit(
        binding(launch('trusted')),
        launch('untrusted', { configHome: '/other' }),
        tower,
        'owner',
        3,
      ),
    ).toEqual([])
  })
})
