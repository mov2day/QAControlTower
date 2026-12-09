// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { LaunchContext } from '../../../src/types.js'
import type { CodexSetting } from './compile.js'
import { NOT_TRUSTED, snapshotOf, trustOf, type ConfigReadResponse } from './readback.js'

const REPO = '/r'
const launch = { runtime: 'codex', launchPath: 'manual' } as LaunchContext
const settings: CodexSetting[] = [
  { path: ['sandbox_mode'], value: 'workspace-write' },
  { path: ['permissions', 'control_tower', 'filesystem', '/r/**/.env'], value: 'deny' },
  { path: ['agents', 'research', 'config_file'], value: 'agents/research.toml' },
]
const project = { type: 'project', dotCodexFolder: '/r/.codex' }
const user = { type: 'user', file: '/h/config.toml', profile: null }

const response = (over: Partial<ConfigReadResponse> & { disabled?: string } = {}): ConfigReadResponse => ({
  config: {
    sandbox_mode: 'workspace-write',
    permissions: { control_tower: { filesystem: { '/r/**/.env': 'deny' } } },
    agents: { research: { config_file: '/r/.codex/agents/research.toml' } },
  },
  origins: {
    sandbox_mode: { name: project, version: 'sha256:p' },
    'permissions.control_tower.filesystem./r/**/.env': { name: project, version: 'sha256:p' },
  },
  layers: [
    {
      name: project,
      version: 'sha256:p',
      config: { agents: { research: { config_file: 'x' } } },
      disabledReason: over.disabled ?? null,
    },
    { name: user, version: 'sha256:u', config: {}, disabledReason: null },
  ],
  ...over,
})

describe('trustOf', () => {
  it('reads trust from the project layer', () => {
    expect(trustOf(response(), REPO)).toBe('trusted')
    expect(trustOf(response({ disabled: 'add it as trusted' }), REPO)).toBe('untrusted')
    expect(trustOf(response({ layers: [] }), REPO)).toBe('unknown')
  })
})

describe('snapshotOf', () => {
  it('passes nothing when the project is not trusted', () => {
    const snapshot = snapshotOf(
      response({ disabled: 'add it as trusted', config: {}, origins: {} }),
      settings,
      launch,
      REPO,
    )
    expect(snapshot.trust).toBe('untrusted')
    expect(snapshot.keys.every((key) => key.status === 'not-loaded')).toBe(true)
    expect(snapshot.problems).toEqual([])
    expect(snapshot.warnings[0]).toContain(NOT_TRUSTED)
    expect(snapshot.warnings[0]).toContain('add it as trusted')
    expect(snapshot.kind).toBe('publish-time-snapshot')
  })

  it('shows every key from the project layer with its hash when trusted', () => {
    const snapshot = snapshotOf(response(), settings, launch, REPO)
    expect(snapshot.keys.map((key) => [key.key, key.status, key.origin, key.layerVersion])).toEqual([
      ['sandbox_mode', 'from-project', 'project', 'sha256:p'],
      ['permissions.control_tower.filesystem."/r/**/.env"', 'from-project', 'project', 'sha256:p'],
      ['agents.research.config_file', 'from-project', 'project', 'sha256:p'],
    ])
    expect(snapshot.problems).toEqual([])
  })

  it('is a problem when another layer wins', () => {
    const snapshot = snapshotOf(
      response({
        config: { ...response().config, sandbox_mode: 'danger-full-access' },
        origins: {
          ...response().origins,
          sandbox_mode: { name: { type: 'sessionFlags' }, version: 'sha256:f' },
        },
      }),
      settings,
      launch,
      REPO,
    )
    expect(snapshot.keys[0].status).toBe('overridden')
    expect(snapshot.problems[0]).toContain('from the sessionFlags layer')
  })

  it('is a problem when a key did not resolve', () => {
    const snapshot = snapshotOf(response({ config: {} }), settings, launch, REPO)
    expect(snapshot.keys[0].status).toBe('missing')
    expect(snapshot.problems).toHaveLength(3)
  })

  it('always states the limits of a manual session', () => {
    const snapshot = snapshotOf(response(), settings, launch, REPO)
    expect(snapshot.warnings.join(' ')).toContain('--dangerously-bypass-approvals-and-sandbox')
  })
})
