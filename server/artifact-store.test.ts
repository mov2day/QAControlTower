// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  ArtifactRejected,
  ArtifactStore,
  deliveryOf,
  resolveUnderRoots,
  safeName,
  sniff,
} from './artifact-store.js'

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1),
])
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

let dir: string
let store: ArtifactStore

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ct-artifacts-'))
  store = new ArtifactStore(join(dir, 'artifacts'))
})

const put = async (
  bytes: Buffer | string,
  declared: { mime: string | null; sha256?: string | null },
  max = 1_000_000,
) => {
  const staged = await store.stageBuffer(Buffer.from(bytes), max)
  return store.commit(staged, declared)
}

describe('storing', () => {
  it('keeps bytes content-addressed and records the hash of what was sent', async () => {
    const stored = await put(PNG, { mime: 'image/png', sha256: sha(PNG) })
    expect(stored).toMatchObject({
      mime: 'image/png',
      size: PNG.length,
      sha256: sha(PNG),
      originalSha256: sha(PNG),
      storageKey: sha(PNG),
    })
    expect(stored.redaction.applied).toBe(false)
    expect(await store.exists(stored.storageKey)).toBe(true)
    expect((await store.read(stored.storageKey)).equals(PNG)).toBe(true)
    expect(await store.verify(stored.storageKey)).toBe(true)
  })

  it('deduplicates identical content and leaves nothing in quarantine', async () => {
    await put(PNG, { mime: 'image/png' })
    await put(PNG, { mime: 'image/png' })
    expect(await readdir(join(dir, 'artifacts', '_quarantine'))).toEqual([])
  })

  it('rejects a body over the limit while streaming it, without keeping any of it', async () => {
    const big = Readable.from([Buffer.alloc(600_000), Buffer.alloc(600_000)])
    await expect(store.stage(big, 1_000_000)).rejects.toMatchObject({ status: 413 })
    expect(await readdir(join(dir, 'artifacts', '_quarantine'))).toEqual([])
  })

  it('rejects a producer hash that does not match the bytes', async () => {
    await expect(put(PNG, { mime: 'image/png', sha256: 'f'.repeat(64) })).rejects.toThrow(
      /does not match the SHA-256/,
    )
    expect(await readdir(join(dir, 'artifacts', '_quarantine'))).toEqual([])
  })

  it('rejects content that contradicts its declared type, and unsupported types', async () => {
    await expect(put(PNG, { mime: 'image/jpeg' })).rejects.toMatchObject({ status: 415 })
    await expect(put('hello', { mime: 'image/png' })).rejects.toMatchObject({ status: 415 })
    await expect(put(Buffer.from([0, 1, 2, 3]), { mime: null })).rejects.toThrow(
      /binary but not a supported type/,
    )
    await expect(put('MZ…', { mime: 'application/x-msdownload' })).rejects.toThrow(
      /not an accepted artifact type/,
    )
  })

  it('redacts credentials from text and records both hashes and the marker count', async () => {
    const original = 'step 1\nexport API_TOKEN=abcdef123456\nAuthorization: Bearer abcdefghijklmnop\ndone\n'
    const stored = await put(original, { mime: 'text/plain' })
    const kept = (await store.read(stored.storageKey)).toString()
    expect(kept).not.toMatch(/abcdef123456|abcdefghijklmnop/)
    expect(kept).toContain('step 1')
    expect(stored.redaction).toMatchObject({ applied: true })
    expect(stored.redaction.markers).toBeGreaterThanOrEqual(2)
    expect(stored.originalSha256).toBe(sha(original))
    expect(stored.sha256).toBe(sha(kept))
    expect(stored.sha256).not.toBe(stored.originalSha256)
    expect(await store.verify(stored.storageKey)).toBe(true)
  })

  it('detects a file changed on disk after it was stored', async () => {
    const stored = await put(PNG, { mime: 'image/png' })
    await writeFile(store.pathFor(stored.storageKey), 'tampered')
    expect(await store.verify(stored.storageKey)).toBe(false)
    await store.remove(stored.storageKey)
    expect(await store.exists(stored.storageKey)).toBe(false)
    expect(await store.verify(stored.storageKey)).toBe(false)
  })

  it('refuses a storage key that is not a hash', () => {
    expect(() => store.pathFor('../../etc/passwd')).toThrow(/Invalid storage key/)
  })
})

describe('sniffing and delivery', () => {
  it('recognises binary formats by their first bytes', () => {
    expect(sniff(PNG, null).mime).toBe('image/png')
    expect(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg').mime).toBe('image/jpeg')
    expect(sniff(Buffer.from('PK\x03\x04rest'), 'application/zip').mime).toBe('application/zip')
    expect(sniff(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0]), 'video/webm').mime).toBe('video/webm')
    expect(sniff(Buffer.from('plain words'), null).mime).toBe('text/plain')
  })

  it('serves only known-safe types in the page, and everything else as a download', () => {
    expect(deliveryOf('image/png')).toEqual({ contentType: 'image/png', inline: true })
    expect(deliveryOf('application/json')).toEqual({ contentType: 'text/plain; charset=utf-8', inline: true })
    expect(deliveryOf('text/markdown')).toEqual({ contentType: 'text/plain; charset=utf-8', inline: true })
    for (const mime of [
      'text/html',
      'application/zip',
      'text/xml',
      'image/svg+xml',
      'application/javascript',
    ]) {
      expect(deliveryOf(mime)).toEqual({ contentType: 'application/octet-stream', inline: false })
    }
  })

  it('never lets a name become a path or break a header', () => {
    expect(safeName('../../etc/passwd')).toBe('passwd')
    expect(safeName('a\\b\\c.png')).toBe('c.png')
    expect(safeName('x"\r\nSet-Cookie: a=b')).toBe('xSet-Cookie a=b')
    expect(safeName('...hidden')).toBe('hidden')
    expect(safeName('')).toBe('artifact')
    expect(safeName('x'.repeat(500)).length).toBe(120)
  })
})

describe('local evidence folders', () => {
  it('resolves files under a configured root and refuses everything that escapes it', async () => {
    const root = join(dir, 'evidence')
    await mkdir(join(root, 'sub'), { recursive: true })
    await writeFile(join(root, 'sub', 'shot.png'), PNG)
    await writeFile(join(dir, 'secret.txt'), 'outside')
    await symlink(join(dir, 'secret.txt'), join(root, 'link.txt'))
    await symlink(dir, join(root, 'dirlink'))

    const ok = await resolveUnderRoots([root], 'sub/shot.png')
    expect((await readFile(ok)).equals(PNG)).toBe(true)

    await expect(resolveUnderRoots([root], '../secret.txt')).rejects.toBeInstanceOf(ArtifactRejected)
    await expect(resolveUnderRoots([root], join(dir, 'secret.txt'))).rejects.toThrow(/not allowed/)
    await expect(resolveUnderRoots([root], 'link.txt')).rejects.toThrow(/Symbolic links/)
    await expect(resolveUnderRoots([root], 'dirlink/secret.txt')).rejects.toThrow(/Symbolic links/)
    await expect(resolveUnderRoots([root], 'sub')).rejects.toThrow(/not found/)
    await expect(resolveUnderRoots([root], 'missing.png')).rejects.toThrow(/not found/)
    await expect(resolveUnderRoots([root], 'a\0b')).rejects.toThrow(/not allowed/)
    await expect(resolveUnderRoots([root], 'C:\\Windows\\win.ini')).rejects.toThrow(/not allowed/)
    await expect(resolveUnderRoots([], 'x')).rejects.toThrow(/No evidence folders/)
  })
})
