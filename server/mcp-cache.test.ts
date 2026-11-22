import { describe, expect, it, vi } from 'vitest'
import type { McpServerInfo } from '../src/types.js'
import { createMcpCache } from './mcp-cache.js'

const server = (name: string): McpServerInfo => ({
  name,
  readerId: name,
  type: 'local',
  enabled: true,
  tools: [],
  error: null,
})

describe('MCP discovery cache', () => {
  it('reuses a result within the time limit and reloads after it, or on request', async () => {
    let clock = 0
    const cache = createMcpCache(() => clock, 1000)
    const load = vi.fn(async () => [server('a')])
    await cache.get('k', load)
    clock = 999
    await cache.get('k', load)
    expect(load).toHaveBeenCalledTimes(1)
    clock = 1001
    await cache.get('k', load)
    expect(load).toHaveBeenCalledTimes(2)
    await cache.get('k', load, { refresh: true })
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('shares one discovery between simultaneous asks and keeps keys apart', async () => {
    const cache = createMcpCache()
    const load = vi.fn(async () => [server('a')])
    await Promise.all([cache.get('k', load), cache.get('k', load)])
    expect(load).toHaveBeenCalledTimes(1)
    await cache.get('other', load)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('does not keep a failed discovery', async () => {
    const cache = createMcpCache()
    await expect(cache.get('k', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    const load = vi.fn(async () => [server('a')])
    await cache.get('k', load)
    expect(load).toHaveBeenCalledTimes(1)
  })
})
