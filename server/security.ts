import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const ROLES = ['viewer', 'reviewer', 'owner', 'admin'] as const
export type Role = (typeof ROLES)[number]

export type { Permission } from '../src/lib/permissions.js'
export { can } from '../src/lib/permissions.js'
import type { Permission } from '../src/lib/permissions.js'

/** Maps an API call to the permission it needs. Anything unrecognised needs admin. */
export function requiredPermission(method: string, pathname: string): Permission {
  if (pathname.startsWith('/api/tokens') || pathname.startsWith('/api/webhooks')) return 'admin'
  if (method === 'GET') return 'read'
  if (method === 'POST' && pathname === '/api/bindings') return 'bindings:write'
  if (method === 'PUT' && /^\/api\/bindings\/[^/]+$/.test(pathname)) return 'bindings:write'
  if (method === 'POST' && /^\/api\/bindings\/[^/]+\/publish$/.test(pathname)) return 'publish'
  if (method === 'POST' && pathname === '/api/rollout') return 'publish'
  // A dry run reads configuration and changes nothing, so anyone who can read may ask.
  if (method === 'POST' && /^\/api\/bindings\/[^/]+\/probe$/.test(pathname)) return 'read'
  if (method === 'POST' && /^\/api\/bindings\/[^/]+\/(rules-check|pattern-counts)$/.test(pathname))
    return 'read'
  if (method === 'POST' && /^\/api\/bindings\/[^/]+\/(apply-template|discard-draft|replicate)$/.test(pathname))
    return 'bindings:write'
  if (
    method === 'POST' &&
    /^\/api\/bindings\/[^/]+\/(revoke|skills\/[^/]+\/(revoke|restore))$/.test(pathname)
  )
    return 'revoke'
  if (method === 'POST' && /^\/api\/bindings\/[^/]+\/reinstate\/request$/.test(pathname)) return 'revoke'
  if (method === 'DELETE' && /^\/api\/bindings\/[^/]+\/reinstate$/.test(pathname)) return 'revoke'
  if (method === 'POST' && pathname === '/api/runs') return 'run:start'
  // A trigger starts runs on its owner's behalf, so creating or changing one needs the same right.
  if (pathname === '/api/triggers' || /^\/api\/triggers\/[^/]+(\/(fire|token))?$/.test(pathname))
    return 'run:start'
  if (method === 'DELETE' && /^\/api\/queue\/[^/]+$/.test(pathname)) return 'run:cancel'
  if (method === 'POST' && /^\/api\/bindings\/[^/]+\/instructions\/[^/]+\/approve$/.test(pathname))
    return 'instruction:approve'
  if (method === 'POST' && /^\/api\/runs\/[^/]+\/review$/.test(pathname)) return 'run:review'
  if (method === 'POST' && /^\/api\/runs\/[^/]+\/cancel$/.test(pathname)) return 'run:cancel'
  if (
    method === 'POST' &&
    /^\/api\/runs\/[^/]+\/(ingestions|artifacts|ingestion-credentials)$/.test(pathname)
  )
    return 'run:ingest'
  if (method === 'DELETE' && /^\/api\/runs\/[^/]+\/ingestion-credentials\/[^/]+$/.test(pathname))
    return 'run:ingest'
  if (method === 'POST' && /^\/api\/runs\/[^/]+\/pause$/.test(pathname)) return 'run:pause'
  if (method === 'POST' && /^\/api\/runs\/[^/]+\/resume$/.test(pathname)) return 'run:resume'
  if (method === 'POST' && /^\/api\/runs\/[^/]+\/repair$/.test(pathname)) return 'run:repair'
  return 'admin'
}

export interface Principal {
  id: string
  name: string
  role: Role
}

interface TokenRecord extends Principal {
  hash: string
  createdAt: string
  /** After this moment the token no longer signs in; absent means it does not expire. */
  expiresAt?: string | null
  /** Last successful use, written at most every few minutes. */
  lastUsedAt?: string | null
}

/** How stale the stored `lastUsedAt` may get before it is written again. */
const LAST_USED_WRITE_MS = 5 * 60_000

const expired = (record: TokenRecord, now: number) =>
  Boolean(record.expiresAt) && Date.parse(record.expiresAt!) <= now

/**
 * Slows guessing of a bearer token: after too many wrong tokens from one address, that address is
 * refused outright until the window ends. Random tokens cannot be guessed anyway; a chosen
 * `CT_API_TOKEN` might be.
 */
export class FailedAuthThrottle {
  private readonly failures = new Map<string, { count: number; resetAt: number }>()

  constructor(
    private readonly limit = 20,
    private readonly windowMs = 60_000,
  ) {}

  /** Seconds until this address may try again, or 0 when it is not blocked. */
  retryAfter(address: string, now = Date.now()): number {
    const entry = this.failures.get(address)
    if (!entry) return 0
    if (entry.resetAt <= now) {
      this.failures.delete(address)
      return 0
    }
    return entry.count >= this.limit ? Math.ceil((entry.resetAt - now) / 1000) : 0
  }

  fail(address: string, now = Date.now()): void {
    const entry = this.failures.get(address)
    if (!entry || entry.resetAt <= now) {
      // Addresses that failed once and never returned must not pile up.
      if (this.failures.size > 10_000) this.failures.clear()
      this.failures.set(address, { count: 1, resetAt: now + this.windowMs })
    } else entry.count += 1
  }
}

interface AuthFile {
  /** Derives the per-binding secrets that sign plugin callbacks; never leaves this process. */
  signingKey: string
  tokens: TokenRecord[]
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

const equal = (a: string, b: string) => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Bearer tokens are stored only as SHA-256 hashes; the plaintext is shown once at creation. */
export class AuthStore {
  private file: AuthFile = { signingKey: '', tokens: [] }
  private envAdmin: { hash: string; principal: Principal } | null = null

  constructor(
    private readonly path: string,
    envToken?: string,
  ) {
    if (envToken) {
      this.envAdmin = {
        hash: sha256(envToken),
        principal: { id: 'env-admin', name: 'admin (env)', role: 'admin' },
      }
    }
  }

  /** Returns the bootstrap admin token when this call had to create one. */
  async load(): Promise<string | null> {
    try {
      this.file = JSON.parse(await readFile(this.path, 'utf8')) as AuthFile
      if (!this.file.signingKey) throw new Error('missing signing key')
    } catch {
      this.file = { signingKey: randomBytes(32).toString('hex'), tokens: [] }
      await this.save()
    }
    if (this.file.tokens.length === 0 && !this.envAdmin) {
      const { token } = await this.createToken('admin', 'admin')
      return token
    }
    return null
  }

  /** One write at a time: they share a temporary file. */
  private saving: Promise<void> = Promise.resolve()

  private save(): Promise<void> {
    const next = this.saving.then(async () => {
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.tmp`
      await writeFile(temporary, JSON.stringify(this.file, null, 2), { encoding: 'utf8', mode: 0o600 })
      await rename(temporary, this.path)
    })
    this.saving = next.catch(() => undefined)
    return next
  }

  authenticate(token: string | null, now = Date.now()): Principal | null {
    if (!token) return null
    const hash = sha256(token)
    if (this.envAdmin && equal(hash, this.envAdmin.hash)) return this.envAdmin.principal
    const match = this.file.tokens.find((record) => equal(hash, record.hash))
    if (!match || expired(match, now)) return null
    if (!match.lastUsedAt || now - Date.parse(match.lastUsedAt) >= LAST_USED_WRITE_MS) {
      match.lastUsedAt = new Date(now).toISOString()
      // Bookkeeping only: a failed write must not refuse a valid token.
      void this.save().catch((error) => console.error('[auth] could not record token use:', error))
    }
    return { id: match.id, name: match.name, role: match.role }
  }

  list() {
    return this.file.tokens.map(({ id, name, role, createdAt, expiresAt, lastUsedAt }) => ({
      id,
      name,
      role,
      createdAt,
      expiresAt: expiresAt ?? null,
      lastUsedAt: lastUsedAt ?? null,
    }))
  }

  async createToken(name: string, role: Role, expiresInDays?: number) {
    const token = `ct_${randomBytes(32).toString('base64url')}`
    const created = Date.now()
    const record: TokenRecord = {
      id: `tok_${randomUUID().slice(0, 8)}`,
      name,
      role,
      hash: sha256(token),
      createdAt: new Date(created).toISOString(),
      expiresAt: expiresInDays ? new Date(created + expiresInDays * 86_400_000).toISOString() : null,
      lastUsedAt: null,
    }
    this.file.tokens.push(record)
    await this.save()
    return {
      token,
      record: { id: record.id, name, role, createdAt: record.createdAt, expiresAt: record.expiresAt ?? null },
    }
  }

  async revokeToken(id: string, now = Date.now()): Promise<boolean> {
    const target = this.file.tokens.find((record) => record.id === id)
    if (!target) return false
    const liveAdmins = this.file.tokens.filter((record) => record.role === 'admin' && !expired(record, now))
    if (liveAdmins.length === 1 && liveAdmins[0] === target) {
      throw new Error('The last admin token cannot be revoked.')
    }
    this.file.tokens = this.file.tokens.filter((record) => record.id !== id)
    await this.save()
    return true
  }

  /** Secret shared with the plugin deployed for one binding. */
  adminCount(): number {
    const now = Date.now()
    return (
      this.file.tokens.filter((record) => record.role === 'admin' && !expired(record, now)).length +
      (this.envAdmin ? 1 : 0)
    )
  }

  pluginSecret(bindingId: string): string {
    return createHmac('sha256', this.file.signingKey).update(`plugin:${bindingId}`).digest('hex')
  }
}

export const PLUGIN_MAX_SKEW_MS = 5 * 60_000

export const signPluginRequest = (
  secret: string,
  timestamp: string,
  method: string,
  target: string,
  body: string,
) => createHmac('sha256', secret).update(`${timestamp}\n${method}\n${target}\n${body}`).digest('hex')

export function verifyPluginRequest(
  secret: string,
  headers: { timestamp: string; signature: string },
  method: string,
  target: string,
  body: string,
  now = Date.now(),
): boolean {
  const sent = Number(headers.timestamp)
  if (!Number.isFinite(sent) || Math.abs(now - sent) > PLUGIN_MAX_SKEW_MS) return false
  return equal(signPluginRequest(secret, headers.timestamp, method, target, body), headers.signature)
}

export function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '')
  return match ? match[1] : null
}

export interface RequestOrigins {
  hosts: Set<string>
  origins: Set<string>
}

/** Loopback hosts for this port, plus anything explicitly configured. */
export function allowedRequestOrigins(
  port: number,
  extraHosts: string[],
  extraOrigins: string[],
): RequestOrigins {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, ...extraHosts])
  // The Tower's own pages (the built UI it serves) and the Vite dev server.
  const own = [...hosts].map((host) => `http://${host}`)
  const origins = new Set([...own, 'http://127.0.0.1:5173', 'http://localhost:5173', ...extraOrigins])
  return { hosts, origins }
}
