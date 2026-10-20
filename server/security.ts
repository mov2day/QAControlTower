import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const ROLES = ['viewer', 'reviewer', 'owner', 'admin'] as const
export type Role = (typeof ROLES)[number]

export type Permission =
  | 'read'
  | 'bindings:write'
  | 'publish'
  | 'revoke'
  | 'run:start'
  | 'run:review'
  | 'run:cancel'
  | 'instruction:approve'
  | 'admin'

const GRANTS: Record<Role, Permission[]> = {
  viewer: ['read'],
  reviewer: ['read', 'run:review', 'run:cancel', 'instruction:approve'],
  owner: [
    'read',
    'bindings:write',
    'publish',
    'revoke',
    'run:start',
    'run:review',
    'run:cancel',
    'instruction:approve',
  ],
  admin: [
    'read',
    'bindings:write',
    'publish',
    'revoke',
    'run:start',
    'run:review',
    'run:cancel',
    'instruction:approve',
    'admin',
  ],
}

export const can = (role: Role, permission: Permission) => GRANTS[role].includes(permission)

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
  if (method === 'POST' && /^\/api\/bindings\/[^/]+\/apply-template$/.test(pathname)) return 'bindings:write'
  if (
    method === 'POST' &&
    /^\/api\/bindings\/[^/]+\/(revoke|skills\/[^/]+\/(revoke|restore))$/.test(pathname)
  )
    return 'revoke'
  if (method === 'POST' && /^\/api\/bindings\/[^/]+\/reinstate\/request$/.test(pathname)) return 'revoke'
  if (method === 'DELETE' && /^\/api\/bindings\/[^/]+\/reinstate$/.test(pathname)) return 'revoke'
  if (method === 'POST' && pathname === '/api/runs') return 'run:start'
  if (method === 'POST' && /^\/api\/bindings\/[^/]+\/instructions\/[^/]+\/approve$/.test(pathname))
    return 'instruction:approve'
  if (method === 'POST' && /^\/api\/runs\/[^/]+\/review$/.test(pathname)) return 'run:review'
  if (method === 'POST' && /^\/api\/runs\/[^/]+\/cancel$/.test(pathname)) return 'run:cancel'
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

  private async save() {
    await mkdir(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.tmp`
    await writeFile(temporary, JSON.stringify(this.file, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, this.path)
  }

  authenticate(token: string | null): Principal | null {
    if (!token) return null
    const hash = sha256(token)
    if (this.envAdmin && equal(hash, this.envAdmin.hash)) return this.envAdmin.principal
    const match = this.file.tokens.find((record) => equal(hash, record.hash))
    return match ? { id: match.id, name: match.name, role: match.role } : null
  }

  list() {
    return this.file.tokens.map(({ id, name, role, createdAt }) => ({ id, name, role, createdAt }))
  }

  async createToken(name: string, role: Role) {
    const token = `ct_${randomBytes(32).toString('base64url')}`
    const record: TokenRecord = {
      id: `tok_${randomUUID().slice(0, 8)}`,
      name,
      role,
      hash: sha256(token),
      createdAt: new Date().toISOString(),
    }
    this.file.tokens.push(record)
    await this.save()
    return { token, record: { id: record.id, name, role, createdAt: record.createdAt } }
  }

  async revokeToken(id: string): Promise<boolean> {
    const target = this.file.tokens.find((record) => record.id === id)
    if (!target) return false
    if (
      target.role === 'admin' &&
      this.file.tokens.filter((record) => record.role === 'admin').length === 1
    ) {
      throw new Error('The last admin token cannot be revoked.')
    }
    this.file.tokens = this.file.tokens.filter((record) => record.id !== id)
    await this.save()
    return true
  }

  /** Secret shared with the plugin deployed for one binding. */
  adminCount(): number {
    return this.file.tokens.filter((record) => record.role === 'admin').length + (this.envAdmin ? 1 : 0)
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
  const origins = new Set(['http://127.0.0.1:5173', 'http://localhost:5173', ...extraOrigins])
  return { hosts, origins }
}
