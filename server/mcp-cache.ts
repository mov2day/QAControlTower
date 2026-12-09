import type { McpServerInfo } from '../src/types.js'

/**
 * Discovery starts local MCP servers to list their tools, which takes seconds, so a result is kept briefly per
 * runtime and repository. A person who has just changed a configuration asks for a refresh.
 */
export const MCP_CACHE_TTL_MS = 10 * 60_000

interface Entry {
  at: number
  servers: McpServerInfo[]
}

export function createMcpCache(now: () => number = Date.now, ttlMs: number = MCP_CACHE_TTL_MS) {
  const entries = new Map<string, Entry>()
  const pending = new Map<string, Promise<McpServerInfo[]>>()
  return {
    async get(
      key: string,
      load: () => Promise<McpServerInfo[]>,
      options: { refresh?: boolean } = {},
    ): Promise<McpServerInfo[]> {
      const hit = entries.get(key)
      if (!options.refresh && hit && now() - hit.at < ttlMs) return hit.servers
      // Two screens asking at once share one discovery.
      const running = pending.get(key)
      if (running) return running
      const started = load()
        .then((servers) => {
          entries.set(key, { at: now(), servers })
          return servers
        })
        .finally(() => pending.delete(key))
      pending.set(key, started)
      return started
    },
    clear: () => entries.clear(),
  }
}
