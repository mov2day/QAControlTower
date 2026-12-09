import type { ConnectorInfo } from '../../../src/types.js'
import { queryCodex, type CodexQueryOptions } from './readback.js'

interface CodexApp {
  id: string
  name: string
  description?: string | null
  isAccessible?: boolean
  isEnabled?: boolean
  pluginDisplayNames?: string[]
}

/**
 * The apps Codex has connected on the person's account (what its Plugins screen calls Apps). `app/list` returns
 * thousands of catalog entries, accessible ones first, so only the accessible ones are kept and paging stops at
 * the first page without any. Read-only.
 */
export async function discoverCodexApps(
  cwd: string,
  query: CodexQueryOptions,
  maxPages = 8,
): Promise<ConnectorInfo[]> {
  const apps: CodexApp[] = []
  let cursor: string | null = null
  for (let page = 0; page < maxPages; page++) {
    // Codex asks the account service for this and now and then answers "Failed to send request"; a retry works.
    let reply: Awaited<ReturnType<typeof queryCodex>>[number] | undefined
    for (let attempt = 0; attempt < 3; attempt++) {
      ;[reply] = await queryCodex(cwd, [{ method: 'app/list', params: cursor ? { cursor } : {} }], {
        ...query,
        // The catalog is thousands of entries, which Codex takes a while to assemble.
        timeoutMs: query.timeoutMs ?? 120_000,
      })
      if (!reply.error) break
    }
    if (!reply || reply.error) throw new Error(reply?.error?.message ?? 'Codex did not answer.')
    const result = reply.result as { data: CodexApp[]; nextCursor: string | null }
    const connected = result.data.filter((app) => app.isAccessible)
    apps.push(...connected)
    cursor = result.nextCursor
    if (!cursor) break
  }
  return apps.map((app) => ({
    id: app.id,
    name: app.name,
    description: app.description ?? null,
    runtime: 'codex',
    source: 'account',
    status: app.isEnabled === false ? 'off' : 'connected',
    reachesRuns: false,
    note: 'A connector on your ChatGPT account. It reaches a run through a plugin: allow the plugin that carries it.',
  }))
}
