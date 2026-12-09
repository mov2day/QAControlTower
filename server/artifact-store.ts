import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Readable } from 'node:stream'
import { REDACTION_POLICY_VERSION, redactString } from './redact.js'

export class ArtifactRejected extends Error {
  constructor(
    message: string,
    readonly status: 400 | 413 | 415 | 507 = 400,
  ) {
    super(message)
    this.name = 'ArtifactRejected'
  }
}

/** Types the Tower will keep, and how each may be shown. Everything else is refused. */
const ALLOWED: Record<string, { inline: boolean; text: boolean }> = {
  'image/png': { inline: true, text: false },
  'image/jpeg': { inline: true, text: false },
  'image/gif': { inline: true, text: false },
  'image/webp': { inline: true, text: false },
  'video/webm': { inline: true, text: false },
  'video/mp4': { inline: true, text: false },
  'application/zip': { inline: false, text: false },
  'text/plain': { inline: true, text: true },
  'text/markdown': { inline: true, text: true },
  'application/json': { inline: true, text: true },
  'text/xml': { inline: false, text: true },
  'application/xml': { inline: false, text: true },
  'text/html': { inline: false, text: true },
}

const TEXT_REDACTION_LIMIT = 5 * 1024 * 1024

export interface SniffResult {
  mime: string
  inline: boolean
  text: boolean
}

const startsWith = (head: Buffer, bytes: number[], offset = 0) =>
  bytes.every((byte, index) => head[offset + index] === byte)

/** Looks at the first bytes. A declared type that the content contradicts is refused, not trusted. */
export function sniff(head: Buffer, declared: string | null): SniffResult {
  const kind = (declared ?? '').split(';')[0].trim().toLowerCase()
  let detected: string | null = null
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47])) detected = 'image/png'
  else if (startsWith(head, [0xff, 0xd8, 0xff])) detected = 'image/jpeg'
  else if (head.subarray(0, 4).toString('latin1') === 'GIF8') detected = 'image/gif'
  else if (
    head.subarray(0, 4).toString('latin1') === 'RIFF' &&
    head.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    detected = 'image/webp'
  else if (startsWith(head, [0x50, 0x4b, 0x03, 0x04]) || startsWith(head, [0x50, 0x4b, 0x05, 0x06]))
    detected = 'application/zip'
  else if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) detected = 'video/webm'
  else if (head.subarray(4, 8).toString('latin1') === 'ftyp') detected = 'video/mp4'

  if (detected) {
    if (kind && kind !== 'application/octet-stream' && kind !== detected) {
      throw new ArtifactRejected(`The content is ${detected}, but it was declared as ${kind}.`, 415)
    }
    return { mime: detected, ...pick(detected) }
  }

  // Not a known binary format: it must be text, and a declared binary type is a contradiction.
  if (head.includes(0)) throw new ArtifactRejected('The content is binary but not a supported type.', 415)
  const mime = kind && kind !== 'application/octet-stream' ? kind : 'text/plain'
  if (!ALLOWED[mime] || !ALLOWED[mime].text)
    throw new ArtifactRejected(`${mime} is not an accepted artifact type.`, 415)
  return { mime, ...pick(mime) }
}

const pick = (mime: string) => ({ inline: ALLOWED[mime].inline, text: ALLOWED[mime].text })

/** How a stored artifact may be delivered: only known-safe types render in the page, and text is always plain text. */
export function deliveryOf(mime: string): { contentType: string; inline: boolean } {
  const entry = ALLOWED[mime]
  if (!entry?.inline) return { contentType: 'application/octet-stream', inline: false }
  return { contentType: entry.text ? 'text/plain; charset=utf-8' : mime, inline: true }
}

/** A name safe to show and to put in a header. It is never used to build a path. */
export function safeName(input: string, fallback = 'artifact'): string {
  // eslint-disable-next-line no-control-regex
  const base =
    input
      .split(/[\\/]/)
      .pop()
      ?.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '')
      .trim() ?? ''
  const cleaned = base.replace(/^\.+/, '').slice(0, 120)
  return cleaned || fallback
}

export interface StagedArtifact {
  path: string
  size: number
  sha256: string
  head: Buffer
}

export interface StoredArtifact {
  storageKey: string
  mime: string
  size: number
  sha256: string
  originalSha256: string
  redaction: { applied: boolean; markers: number; policy: number }
}

/**
 * Content-addressed artifact bytes on local disk. Uploads are written to a quarantine folder and
 * only moved into place after their size, hash and type have been checked.
 */
export class ArtifactStore {
  constructor(
    private readonly root: string,
    /** Free bytes on the volume holding the store; injectable so storage pressure can be tested. */
    private readonly freeBytes: () => Promise<number> = async () => {
      await mkdir(root, { recursive: true })
      const info = await statfs(root)
      return Number(info.bavail) * Number(info.bsize)
    },
    /** Space that must stay free for the database and the rest of the system. */
    private readonly reserveBytes = 256 * 1024 * 1024,
  ) {}

  /** Refuses new bytes when keeping them would eat into the reserve, rather than filling the disk. */
  async ensureSpace(needed: number): Promise<void> {
    const free = await this.freeBytes()
    if (free - needed < this.reserveBytes) {
      throw new ArtifactRejected(
        `Storage is nearly full (${Math.round(free / 1024 / 1024)} MB free); the Tower keeps ${Math.round(this.reserveBytes / 1024 / 1024)} MB in reserve and will not store more evidence until space is freed.`,
        507,
      )
    }
  }

  /** Removes quarantine leftovers and stored files nothing refers to, once they are old enough to be abandoned. */
  async sweepOrphans(
    isReferenced: (storageKey: string) => boolean,
    now = new Date(),
    graceMs = 60 * 60_000,
  ): Promise<number> {
    let removed = 0
    const old = async (path: string) => now.getTime() - (await stat(path)).mtimeMs > graceMs
    try {
      for (const name of await readdir(this.quarantine)) {
        const path = join(this.quarantine, name)
        if (await old(path)) {
          await rm(path, { force: true })
          removed += 1
        }
      }
    } catch {
      // no quarantine folder yet
    }
    try {
      for (const a of await readdir(this.root)) {
        if (!/^[0-9a-f]{2}$/.test(a)) continue
        for (const b of await readdir(join(this.root, a))) {
          for (const key of await readdir(join(this.root, a, b))) {
            if (!/^[0-9a-f]{64}$/.test(key)) continue
            const path = join(this.root, a, b, key)
            if (!isReferenced(key) && (await old(path))) {
              await rm(path, { force: true })
              removed += 1
            }
          }
        }
      }
    } catch {
      // nothing stored yet
    }
    return removed
  }

  private get quarantine() {
    return join(this.root, '_quarantine')
  }

  pathFor(storageKey: string): string {
    if (!/^[0-9a-f]{64}$/.test(storageKey)) throw new Error('Invalid storage key.')
    return join(this.root, storageKey.slice(0, 2), storageKey.slice(2, 4), storageKey)
  }

  /** Streams to quarantine, enforcing the size limit while reading and hashing the bytes as sent. */
  async stage(source: Readable | AsyncIterable<Buffer>, maxBytes: number): Promise<StagedArtifact> {
    await mkdir(this.quarantine, { recursive: true })
    const path = join(this.quarantine, randomUUID())
    const hash = createHash('sha256')
    const out = createWriteStream(path, { flags: 'wx', mode: 0o600 })
    let size = 0
    const head: Buffer[] = []
    let headBytes = 0
    try {
      for await (const chunk of source as AsyncIterable<Buffer>) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buffer.length
        if (size > maxBytes)
          throw new ArtifactRejected(
            `The artifact is larger than the ${Math.round(maxBytes / 1024 / 1024)} MB limit.`,
            413,
          )
        hash.update(buffer)
        if (headBytes < 8192) {
          head.push(buffer.subarray(0, 8192 - headBytes))
          headBytes += Math.min(buffer.length, 8192 - headBytes)
        }
        if (!out.write(buffer)) await new Promise<void>((done) => out.once('drain', done))
      }
      await new Promise<void>((done, fail) =>
        out.end((error?: Error | null) => (error ? fail(error) : done())),
      )
    } catch (error) {
      out.destroy()
      await rm(path, { force: true })
      throw error
    }
    return { path, size, sha256: hash.digest('hex'), head: Buffer.concat(head) }
  }

  /** Stages bytes already in memory (inline attachments, local files). */
  stageBuffer(bytes: Buffer, maxBytes: number): Promise<StagedArtifact> {
    return this.stage(
      (async function* () {
        yield bytes
      })(),
      maxBytes,
    )
  }

  async discard(staged: StagedArtifact) {
    await rm(staged.path, { force: true })
  }

  /**
   * Checks the declared hash and type, redacts text, and moves the bytes into place. What is kept
   * is the redacted content, so its hash is recorded next to the producer’s.
   */
  async commit(
    staged: StagedArtifact,
    declared: { mime: string | null; sha256?: string | null },
  ): Promise<StoredArtifact> {
    try {
      if (declared.sha256 && declared.sha256.toLowerCase() !== staged.sha256) {
        throw new ArtifactRejected('The content does not match the SHA-256 the producer declared.', 400)
      }
      const kind = sniff(staged.head, declared.mime)
      let finalPath = staged.path
      let size = staged.size
      let sha256 = staged.sha256
      let redaction = { applied: false, markers: 0, policy: REDACTION_POLICY_VERSION }

      if (kind.text && staged.size <= TEXT_REDACTION_LIMIT) {
        const text = await readFile(staged.path, 'utf8')
        const cleaned = redactString(text)
        if (cleaned.markers > 0) {
          const bytes = Buffer.from(cleaned.value, 'utf8')
          finalPath = `${staged.path}.redacted`
          await writeFile(finalPath, bytes, { mode: 0o600 })
          size = bytes.length
          sha256 = createHash('sha256').update(bytes).digest('hex')
          redaction = { applied: true, markers: cleaned.markers, policy: REDACTION_POLICY_VERSION }
        }
      } else if (kind.text) {
        // Too big to scan here; keep it, but say plainly that it was not scanned.
        redaction = { applied: false, markers: 0, policy: REDACTION_POLICY_VERSION }
      }

      const target = this.pathFor(sha256)
      await mkdir(dirname(target), { recursive: true })
      if (existsSync(target)) await rm(finalPath, { force: true })
      else await rename(finalPath, target)
      if (finalPath !== staged.path) await rm(staged.path, { force: true })
      return { storageKey: sha256, mime: kind.mime, size, sha256, originalSha256: staged.sha256, redaction }
    } catch (error) {
      await rm(staged.path, { force: true })
      await rm(`${staged.path}.redacted`, { force: true })
      throw error
    }
  }

  open(storageKey: string): Readable {
    return createReadStream(this.pathFor(storageKey))
  }

  async read(storageKey: string): Promise<Buffer> {
    return readFile(this.pathFor(storageKey))
  }

  async exists(storageKey: string): Promise<boolean> {
    try {
      return (await stat(this.pathFor(storageKey))).isFile()
    } catch {
      return false
    }
  }

  async remove(storageKey: string) {
    await rm(this.pathFor(storageKey), { force: true })
  }

  /** Re-hashes the bytes on disk, to detect a file that changed after it was stored. */
  async verify(storageKey: string): Promise<boolean> {
    if (!(await this.exists(storageKey))) return false
    const hash = createHash('sha256')
    for await (const chunk of this.open(storageKey)) hash.update(chunk as Buffer)
    return hash.digest('hex') === storageKey
  }
}

/**
 * Resolves a relative path under one of the explicitly configured evidence roots. Absolute paths,
 * `..`, NUL bytes and any symlink (in the file or its folders) are refused, so a report can never
 * point the Tower at a file outside the folders an operator chose to expose.
 */
export async function resolveUnderRoots(roots: string[], rel: string): Promise<string> {
  if (roots.length === 0) throw new ArtifactRejected('No evidence folders are configured on this Tower.', 400)
  if (!rel || rel.includes('\0') || isAbsolute(rel) || /^[A-Za-z]:/.test(rel))
    throw new ArtifactRejected('That path is not allowed.', 400)
  for (const root of roots) {
    let realRoot: string
    try {
      realRoot = await realpath(root)
    } catch {
      continue
    }
    const candidate = resolve(realRoot, rel)
    const inside = relative(realRoot, candidate)
    if (inside.startsWith('..') || isAbsolute(inside)) continue
    try {
      const real = await realpath(candidate)
      if (real !== candidate) throw new ArtifactRejected('Symbolic links are not followed.', 400)
      if ((await lstat(candidate)).isSymbolicLink() || !(await stat(candidate)).isFile()) continue
      if (!real.startsWith(realRoot + sep)) continue
      return real
    } catch (error) {
      if (error instanceof ArtifactRejected) throw error
    }
  }
  throw new ArtifactRejected('That file was not found under a configured evidence folder.', 400)
}
