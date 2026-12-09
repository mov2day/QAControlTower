// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { FLOOR, type PluginPolicy } from '../../policy.js'
import { codexConfigToml, permissionProfileToml, profileId, stageSandbox } from './driver-profile.js'

const policy = {
  agents: {
    implementer: {
      ...FLOOR,
      read: { default: 'allow', allow: [], deny: ['**/.env', '/etc/secret', 'keys/**', '**/.env'] },
    },
  },
  floor: { ...FLOOR, read: { default: 'allow', allow: [], deny: ['*.pem'] } },
} as unknown as PluginPolicy

describe('stage sandbox', () => {
  it('makes relative denials absolute under the repository, keeps absolute ones, drops duplicates', () => {
    expect(stageSandbox(policy, 'implementer', '/repo')).toEqual({
      writableRoots: [],
      deniedReads: ['/repo/**/.env', '/etc/secret', '/repo/keys/**'],
      network: false,
    })
  })

  it('uses the floor for an agent the policy does not name, and passes writable roots through', () => {
    expect(stageSandbox(policy, 'stranger', '/repo', ['/tmp/x'])).toEqual({
      writableRoots: ['/tmp/x'],
      deniedReads: ['/repo/*.pem'],
      network: false,
    })
  })
})

describe('permission profile', () => {
  it('ids are safe TOML keys', () => {
    expect(profileId('web-reader')).toBe('ct_web_reader')
  })

  it('starts read-only, writes only the roots, denies the secrets, keeps temp folders read-only', () => {
    const toml = permissionProfileToml('ct_x', {
      writableRoots: ['/repo/out'],
      deniedReads: ['/repo/**/.env', '/repo/a "b"'],
      network: false,
    })
    expect(toml).toBe(
      [
        '[permissions.ct_x]',
        'extends = ":read-only"',
        '[permissions.ct_x.filesystem]',
        '"/repo/out" = "write"',
        '"/repo/**/.env" = "deny"',
        '"/repo/a \\"b\\"" = "deny"',
        '":tmpdir" = "read"',
        '":slash_tmp" = "read"',
        '',
      ].join('\n'),
    )
  })

  it('the config sets a read-only default before any profile', () => {
    const toml = codexConfigToml([
      { id: 'ct_a', sandbox: { writableRoots: [], deniedReads: [], network: false } },
    ])
    expect(toml.indexOf('default_permissions = ":read-only"')).toBeLessThan(
      toml.indexOf('[permissions.ct_a]'),
    )
    expect(toml).toContain('[features]\nmulti_agent = false')
  })
})
