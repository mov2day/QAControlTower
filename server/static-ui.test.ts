// @vitest-environment node
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createStaticUi } from './static-ui.js'

const reply = () => {
  const seen = { status: 0, headers: {} as Record<string, string>, body: '' }
  const res = {
    writeHead: (status: number, headers: Record<string, string>) => {
      seen.status = status
      seen.headers = headers
    },
    end: (body?: Buffer | string) => {
      seen.body = body ? String(body) : ''
    },
  } as unknown as ServerResponse
  return { res, seen }
}

const built = async () => {
  const root = await mkdtemp(join(tmpdir(), 'ct-ui-'))
  const dist = join(root, 'dist')
  await mkdir(join(dist, 'assets'), { recursive: true })
  await writeFile(join(dist, 'index.html'), '<!doctype html><div id="root"></div>')
  await writeFile(join(dist, 'assets', 'index-abc.js'), 'console.log(1)')
  await writeFile(join(root, 'secret.txt'), 'outside the build')
  return dist
}

describe('built UI', () => {
  it('serves assets, and the page for any route of the app', async () => {
    const serve = createStaticUi(await built())
    const asset = reply()
    expect(await serve('GET', '/assets/index-abc.js', asset.res)).toBe(true)
    expect(asset.seen).toMatchObject({ status: 200, body: 'console.log(1)' })
    expect(asset.seen.headers['content-type']).toContain('text/javascript')
    expect(asset.seen.headers['cache-control']).toContain('immutable')

    for (const path of ['/', '/runs/run_1', '/bindings/bnd_1']) {
      const page = reply()
      expect(await serve('GET', path, page.res)).toBe(true)
      expect(page.seen.body).toContain('id="root"')
      expect(page.seen.headers['cache-control']).toBe('no-cache')
    }

    const head = reply()
    expect(await serve('HEAD', '/', head.res)).toBe(true)
    expect(head.seen).toMatchObject({ status: 200, body: '' })
  })

  it('never reads outside the build, and leaves the API alone', async () => {
    const serve = createStaticUi(await built())
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/../../secret.txt']) {
      const out = reply()
      expect(await serve('GET', path, out.res)).toBe(true)
      expect(out.seen.status).toBe(404)
      expect(out.seen.body).not.toContain('outside')
    }
    const missing = reply()
    expect(await serve('GET', '/assets/gone.js', missing.res)).toBe(true)
    expect(missing.seen.status).toBe(404)

    const none = reply()
    expect(await serve('GET', '/api/state', none.res)).toBe(false)
    expect(await serve('POST', '/', none.res)).toBe(false)
    expect(await serve('GET', '/%E0%A4%A', none.res)).toBe(false)
    expect(none.seen.status).toBe(0)
  })

  it('stands aside when nothing has been built', async () => {
    const serve = createStaticUi(join(tmpdir(), 'ct-ui-does-not-exist'))
    const out = reply()
    expect(await serve('GET', '/', out.res)).toBe(false)
  })
})
