import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
}

/**
 * Serves the built UI (`pnpm build`) from the API's own port, so the Tower can run as one process.
 * Returns false when there is no build or the request is not for a page, and the caller carries on.
 */
export function createStaticUi(root: string) {
  const base = resolve(root)
  const index = join(base, 'index.html')

  return async function serve(method: string, pathname: string, res: ServerResponse): Promise<boolean> {
    if ((method !== 'GET' && method !== 'HEAD') || pathname.startsWith('/api/') || pathname === '/api')
      return false
    if (!existsSync(index)) return false

    let decoded: string
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      return false
    }
    const target = resolve(base, `.${decoded}`)
    const inside = target === base || target.startsWith(base + sep)
    const isFile =
      inside &&
      target !== base &&
      (await stat(target).then(
        (s) => s.isFile(),
        () => false,
      ))
    // A path with an extension that is not a file is a missing asset, not a page of the app.
    if (!isFile && extname(decoded) !== '') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Not found')
      return true
    }
    const file = isFile ? target : index
    const body = await readFile(file)
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      // Built assets carry a content hash in their name; the page itself must always be fresh.
      'cache-control':
        decoded.startsWith('/assets/') && isFile ? 'public, max-age=31536000, immutable' : 'no-cache',
    })
    res.end(method === 'HEAD' ? undefined : body)
    return true
  }
}
