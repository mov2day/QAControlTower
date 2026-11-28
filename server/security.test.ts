import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  AuthStore,
  FailedAuthThrottle,
  bearerToken,
  can,
  requiredPermission,
  signPluginRequest,
  verifyPluginRequest,
} from './security.js'

const freshStore = async (envToken?: string) => {
  const dir = await mkdtemp(join(tmpdir(), 'ct-auth-'))
  const store = new AuthStore(join(dir, 'auth.json'), envToken)
  return { store, bootstrap: await store.load(), file: join(dir, 'auth.json') }
}

describe('roles', () => {
  it('maps API calls to permissions', () => {
    expect(requiredPermission('GET', '/api/state')).toBe('read')
    expect(requiredPermission('PUT', '/api/bindings/bnd_1')).toBe('bindings:write')
    expect(requiredPermission('POST', '/api/bindings/bnd_1/publish')).toBe('publish')
    expect(requiredPermission('POST', '/api/bindings/bnd_1/replicate')).toBe('bindings:write')
    expect(requiredPermission('POST', '/api/bindings/bnd_1/discard-draft')).toBe('bindings:write')
    expect(requiredPermission('GET', '/api/bindings/bnd_1/published-config')).toBe('read')
    expect(requiredPermission('POST', '/api/bindings/bnd_1/revoke')).toBe('revoke')
    expect(requiredPermission('POST', '/api/bindings/bnd_1/skills/a-b/restore')).toBe('revoke')
    expect(requiredPermission('POST', '/api/bindings/bnd_1/reinstate/request')).toBe('revoke')
    expect(requiredPermission('DELETE', '/api/bindings/bnd_1/reinstate')).toBe('revoke')
    expect(requiredPermission('POST', '/api/bindings/bnd_1/reinstate/approve')).toBe('admin')
    expect(requiredPermission('POST', '/api/emergency/deny')).toBe('admin')
    expect(requiredPermission('POST', '/api/bindings/bnd_1/instructions/planner/approve')).toBe(
      'instruction:approve',
    )
    expect(requiredPermission('POST', '/api/bindings/bnd_1/probe')).toBe('read')
    expect(requiredPermission('POST', '/api/rollout')).toBe('publish')
    expect(requiredPermission('GET', '/api/rollout')).toBe('read')
    expect(requiredPermission('GET', '/api/webhooks')).toBe('admin')
    expect(requiredPermission('DELETE', '/api/webhooks/wh_1')).toBe('admin')
    expect(requiredPermission('POST', '/api/runs')).toBe('run:start')
    expect(requiredPermission('POST', '/api/runs/r1/review')).toBe('run:review')
    expect(requiredPermission('POST', '/api/runs/r1/pause')).toBe('run:pause')
    expect(requiredPermission('POST', '/api/runs/r1/resume')).toBe('run:resume')
    expect(requiredPermission('POST', '/api/runs/r1/repair')).toBe('run:repair')
    expect(requiredPermission('GET', '/api/tokens')).toBe('admin')
    expect(requiredPermission('DELETE', '/api/anything-new')).toBe('admin')
  })

  it('grants least privilege per role', () => {
    expect(can('viewer', 'read')).toBe(true)
    expect(can('viewer', 'run:review')).toBe(false)
    expect(can('reviewer', 'run:review')).toBe(true)
    expect(can('reviewer', 'publish')).toBe(false)
    expect(can('owner', 'revoke')).toBe(true)
    expect(can('owner', 'admin')).toBe(false)
    expect(can('admin', 'admin')).toBe(true)
  })
})

describe('AuthStore', () => {
  it('creates a bootstrap admin token once and stores only its hash', async () => {
    const { store, bootstrap, file } = await freshStore()
    expect(bootstrap).toMatch(/^ct_/)
    expect(store.authenticate(bootstrap)).toMatchObject({ role: 'admin' })
    expect(store.authenticate('ct_wrong')).toBeNull()
    expect(store.authenticate(null)).toBeNull()

    const again = new AuthStore(file)
    expect(await again.load()).toBeNull()
    expect(again.authenticate(bootstrap)).toMatchObject({ role: 'admin' })
    expect(await readFile(file, 'utf8')).not.toContain(bootstrap!)
  })

  it('creates and revokes tokens, protecting the last admin', async () => {
    const { store, bootstrap } = await freshStore()
    const { token, record } = await store.createToken('qa', 'reviewer')
    expect(store.authenticate(token)).toMatchObject({ name: 'qa', role: 'reviewer' })
    expect(await store.revokeToken(record.id)).toBe(true)
    expect(store.authenticate(token)).toBeNull()

    const adminId = store.list().find((entry) => entry.role === 'admin')!.id
    await expect(store.revokeToken(adminId)).rejects.toThrow(/last admin/)
    expect(store.authenticate(bootstrap)).not.toBeNull()
  })

  it('stops accepting a token once it expires, and says when it was last used', async () => {
    const { store, file } = await freshStore()
    const { token, record } = await store.createToken('ci', 'viewer', 30)
    const created = Date.parse(record.createdAt)
    expect(Date.parse(record.expiresAt!) - created).toBe(30 * 86_400_000)
    expect(store.list().find((entry) => entry.id === record.id)).toMatchObject({ lastUsedAt: null })

    expect(store.authenticate(token, created + 29 * 86_400_000)).toMatchObject({ name: 'ci' })
    expect(store.authenticate(token, created + 30 * 86_400_000)).toBeNull()
    expect(store.list().find((entry) => entry.id === record.id)?.lastUsedAt).toBe(
      new Date(created + 29 * 86_400_000).toISOString(),
    )

    // The use is written to disk, and a token issued without an expiry never expires.
    await store.createToken('forever', 'viewer')
    const reloaded = new AuthStore(file)
    await reloaded.load()
    expect(reloaded.list().find((entry) => entry.id === record.id)?.lastUsedAt).not.toBeNull()
    expect(reloaded.list().find((entry) => entry.name === 'forever')).toMatchObject({ expiresAt: null })
  })

  it('does not count an expired admin token as the last admin', async () => {
    const { store, bootstrap } = await freshStore()
    const { record } = await store.createToken('temp admin', 'admin', 1)
    const bootstrapId = store.list().find((entry) => entry.name === 'admin')!.id
    const later = Date.parse(record.createdAt) + 2 * 86_400_000
    // The temporary admin has lapsed, so the bootstrap token is the only one that still signs in.
    await expect(store.revokeToken(bootstrapId, later)).rejects.toThrow(/last admin/)
    expect(await store.revokeToken(record.id, later)).toBe(true)
    expect(store.authenticate(bootstrap, later)).not.toBeNull()
  })

  it('blocks an address after repeated wrong tokens, until the window ends', () => {
    const throttle = new FailedAuthThrottle(3, 60_000)
    const at = 1_000_000
    throttle.fail('10.0.0.1', at)
    throttle.fail('10.0.0.1', at + 1)
    expect(throttle.retryAfter('10.0.0.1', at + 2)).toBe(0)
    throttle.fail('10.0.0.1', at + 2)
    expect(throttle.retryAfter('10.0.0.1', at + 3)).toBe(60)
    expect(throttle.retryAfter('10.0.0.2', at + 3)).toBe(0)
    expect(throttle.retryAfter('10.0.0.1', at + 60_000)).toBe(0)
    throttle.fail('10.0.0.1', at + 60_001)
    expect(throttle.retryAfter('10.0.0.1', at + 60_002)).toBe(0)
  })

  it('honours CT_API_TOKEN without creating a bootstrap token', async () => {
    const { store, bootstrap } = await freshStore('my-secret-token')
    expect(bootstrap).toBeNull()
    expect(store.authenticate('my-secret-token')).toMatchObject({ role: 'admin' })
  })

  it('derives distinct, stable plugin secrets per binding', async () => {
    const { store, file } = await freshStore()
    expect(store.pluginSecret('bnd_a')).toBe(store.pluginSecret('bnd_a'))
    expect(store.pluginSecret('bnd_a')).not.toBe(store.pluginSecret('bnd_b'))
    const reloaded = new AuthStore(file)
    await reloaded.load()
    expect(reloaded.pluginSecret('bnd_a')).toBe(store.pluginSecret('bnd_a'))
  })
})

describe('plugin request signing', () => {
  const now = 1_700_000_000_000
  const sign = (body: string, at = now) => ({
    timestamp: String(at),
    signature: signPluginRequest('s3cret', String(at), 'POST', '/api/plugin/event', body),
  })

  it('accepts a correctly signed request', () => {
    expect(verifyPluginRequest('s3cret', sign('{}'), 'POST', '/api/plugin/event', '{}', now)).toBe(true)
  })

  it('rejects a changed body, path, method, secret or stale timestamp', () => {
    const headers = sign('{"a":1}')
    expect(verifyPluginRequest('s3cret', headers, 'POST', '/api/plugin/event', '{"a":2}', now)).toBe(false)
    expect(verifyPluginRequest('s3cret', headers, 'POST', '/api/other', '{"a":1}', now)).toBe(false)
    expect(verifyPluginRequest('s3cret', headers, 'GET', '/api/plugin/event', '{"a":1}', now)).toBe(false)
    expect(verifyPluginRequest('nope', headers, 'POST', '/api/plugin/event', '{"a":1}', now)).toBe(false)
    expect(
      verifyPluginRequest('s3cret', headers, 'POST', '/api/plugin/event', '{"a":1}', now + 10 * 60_000),
    ).toBe(false)
  })
})

describe('bearerToken', () => {
  it('extracts only well-formed bearer headers', () => {
    expect(bearerToken('Bearer abc')).toBe('abc')
    expect(bearerToken('bearer abc')).toBe('abc')
    expect(bearerToken('Basic abc')).toBeNull()
    expect(bearerToken(undefined)).toBeNull()
  })
})
