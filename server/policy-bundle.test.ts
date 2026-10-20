// @vitest-environment node
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Binding } from '../src/types.js'
// @ts-expect-error — plain JS asset deployed verbatim into governed repositories.
import { canonicalJson as pluginCanonicalJson, policyTrust } from './assets/control-tower/core.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from './catalog.js'
import {
  compilePluginPolicy,
  policyFileStatus,
  signPolicy,
  verifyPolicySignature,
  type PluginPolicy,
} from './compile.js'
import { readPolicyFile, renewPolicy } from './deploy.js'
import { canonicalJson } from './hash.js'

const SECRET = 'bundle-secret'
const minutes = (n: number) => n * 60_000

const makeBinding = (repositoryPath: string, overrides: Partial<Binding> = {}): Binding => ({
  id: 'bnd_1',
  repositoryName: 'demo',
  repositoryPath,
  status: 'published',
  policyVersion: 2,
  defaultModel: null,
  agents: cloneBuiltInAgents(),
  pipeline: structuredClone(DEFAULT_PIPELINE),
  budgets: { maxRunMinutes: 10, maxRepairAttempts: 2 },
  reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
  revokedSkills: [],
  createdAt: '',
  updatedAt: '',
  publishedAt: null,
  revocation: null,
  lastDeployment: null,
  ...overrides,
})

const install = async (binding: Binding, issued: Date, offline = binding.offline) => {
  await mkdir(join(binding.repositoryPath, '.opencode'), { recursive: true })
  const policy = signPolicy(compilePluginPolicy(binding, 'http://127.0.0.1:1'), SECRET, offline, issued)
  await writeFile(
    join(binding.repositoryPath, '.opencode', 'control-tower.policy.json'),
    JSON.stringify(policy),
  )
  return policy
}

describe('signPolicy', () => {
  it('produces a signature the server and the plugin both verify', () => {
    const policy = signPolicy(compilePluginPolicy(makeBinding('/r'), 'http://x'), SECRET)
    // Round-trip through JSON, as the file on disk would be.
    const onDisk = JSON.parse(JSON.stringify(policy)) as PluginPolicy
    expect(verifyPolicySignature(onDisk, SECRET)).toBe(true)
    expect(policyTrust(onDisk, SECRET, Date.now())).toEqual({ state: 'valid' })
    expect(verifyPolicySignature(onDisk, 'other')).toBe(false)
  })

  it('has no expiry for revoked or org-denied policies, so they can never lapse into allowing', () => {
    const revoked = signPolicy(
      compilePluginPolicy(makeBinding('/r', { status: 'revoked' }), 'http://x'),
      SECRET,
    )
    expect(revoked.bundle?.expiresAt).toBeNull()
    const denied = signPolicy(
      { ...compilePluginPolicy(makeBinding('/r'), 'http://x'), orgDeny: { reason: 'r', at: 'a' } },
      SECRET,
    )
    expect(denied.bundle?.expiresAt).toBeNull()
  })

  it('sets the validity window from the offline configuration', () => {
    const now = new Date('2026-01-01T00:00:00Z')
    const policy = signPolicy(
      compilePluginPolicy(makeBinding('/r'), 'http://x'),
      SECRET,
      { mode: 'grace', ttlMinutes: 60, graceMinutes: 15 },
      now,
    )
    expect(policy.bundle).toMatchObject({
      issuedAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-01T01:00:00.000Z',
      graceUntil: '2026-01-01T01:15:00.000Z',
      mode: 'grace',
    })
  })

  it('serialises exactly like the plugin so signatures agree', () => {
    const policy = compilePluginPolicy(makeBinding('/r'), 'http://x')
    expect(canonicalJson(policy)).toBe(pluginCanonicalJson(policy))
    expect(canonicalJson({ b: [1, { z: undefined, a: 'é' }], a: null })).toBe(
      pluginCanonicalJson({ a: null, b: [1, { a: 'é', z: undefined }] }),
    )
  })
})

describe('policyFileStatus', () => {
  it('classifies valid, expired, grace, tampered, unsigned and missing', () => {
    const base = compilePluginPolicy(makeBinding('/r'), 'http://x')
    const issued = new Date('2026-01-01T00:00:00Z')
    const at = (m: number) => issued.getTime() + minutes(m)
    const closed = signPolicy(base, SECRET, { mode: 'fail-closed', ttlMinutes: 10, graceMinutes: 0 }, issued)
    expect(policyFileStatus(closed, SECRET, at(5)).state).toBe('valid')
    expect(policyFileStatus(closed, SECRET, at(11)).state).toBe('expired')

    const grace = signPolicy(base, SECRET, { mode: 'grace', ttlMinutes: 10, graceMinutes: 20 }, issued)
    expect(policyFileStatus(grace, SECRET, at(15)).state).toBe('grace')
    expect(policyFileStatus(grace, SECRET, at(40)).state).toBe('expired')

    const edited = structuredClone(closed)
    edited.policyVersion = 99
    expect(policyFileStatus(edited, SECRET, at(1)).state).toBe('tampered')
    expect(policyFileStatus(base, SECRET, at(1)).state).toBe('unsigned')
    expect(policyFileStatus(null, SECRET).state).toBe('missing')
  })
})

describe('renewPolicy', () => {
  const tempBinding = async (offline = { mode: 'fail-closed' as const, ttlMinutes: 60, graceMinutes: 0 }) =>
    makeBinding(await mkdtemp(join(tmpdir(), 'ct-renew-')), { offline })

  it('leaves a fresh policy alone and renews one past half its lifetime', async () => {
    const binding = await tempBinding()
    const now = new Date('2026-01-01T12:00:00Z')
    await install(binding, new Date(now.getTime() - minutes(10)))
    expect(await renewPolicy(binding, SECRET, null, now)).toBe('fresh')

    await install(binding, new Date(now.getTime() - minutes(40)))
    expect(await renewPolicy(binding, SECRET, null, now)).toBe('renewed')
    const renewed = (await readPolicyFile(binding.repositoryPath))!
    expect(renewed.bundle?.issuedAt).toBe(now.toISOString())
    expect(verifyPolicySignature(renewed, SECRET)).toBe(true)
  })

  it('re-signs what is deployed, so unpublished edits never ride along on a renewal', async () => {
    const binding = await tempBinding()
    const now = new Date('2026-01-01T12:00:00Z')
    await install(binding, new Date(now.getTime() - minutes(50)))
    const edited: Binding = {
      ...binding,
      policyVersion: 7,
      agents: binding.agents.map((a) => ({ ...a, skills: ['injected'] })),
    }
    await renewPolicy(edited, SECRET, null, now)
    const renewed = (await readPolicyFile(binding.repositoryPath))!
    expect(renewed.policyVersion).toBe(2)
    expect(renewed.agents.research.skills).not.toContain('injected')
  })

  it('refuses to bless a policy file that was edited', async () => {
    const binding = await tempBinding()
    const policy = await install(binding, new Date())
    policy.agents.research.edit = { default: 'allow', allow: [], deny: [] }
    await writeFile(
      join(binding.repositoryPath, '.opencode', 'control-tower.policy.json'),
      JSON.stringify(policy),
    )
    expect(await renewPolicy(binding, SECRET, null, new Date(), true)).toBe('tampered')
    const after = await readFile(
      join(binding.repositoryPath, '.opencode', 'control-tower.policy.json'),
      'utf8',
    )
    expect(JSON.parse(after).agents.research.edit.default).toBe('allow')
  })

  it('applies and lifts the organisation deny flag immediately, without waiting for expiry', async () => {
    const binding = await tempBinding()
    const now = new Date()
    await install(binding, now)
    const deny = { reason: 'incident', at: now.toISOString() }

    expect(await renewPolicy(binding, SECRET, deny, now)).toBe('renewed')
    let current = (await readPolicyFile(binding.repositoryPath))!
    expect(current.orgDeny).toEqual(deny)
    expect(current.bundle?.expiresAt).toBeNull()

    expect(await renewPolicy(binding, SECRET, null, now)).toBe('renewed')
    current = (await readPolicyFile(binding.repositoryPath))!
    expect(current.orgDeny).toBeUndefined()
    expect(current.bundle?.expiresAt).not.toBeNull()
  })

  it('reports a repository with no deployed policy', async () => {
    expect(await renewPolicy(await tempBinding(), SECRET, null)).toBe('missing')
  })
})
