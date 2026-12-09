// @vitest-environment node
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Binding } from '../../src/types.js'
import type { InstancePool } from '../opencode-server.js'
import { createOpenCodeAdapter } from './opencode.js'

vi.mock('../mcp.js', () => ({ discoverMcpServers: vi.fn(async () => [{ name: 'docs' }]) }))

const poolWith = (providers: unknown) =>
  ({
    get: vi.fn(async () => ({ providers: async () => providers })),
    release: vi.fn(async () => undefined),
    stopAll: vi.fn(async () => undefined),
  }) as unknown as InstancePool

describe('OpenCode adapter', () => {
  it('identifies itself and bundles the three parts', () => {
    const adapter = createOpenCodeAdapter(poolWith({ providers: [] }))
    expect(adapter.id).toBe('opencode')
    expect(adapter.driver).toBeDefined()
    expect(adapter.materializer).toBeDefined()
    expect(adapter.introspection).toBeDefined()
  })

  it('lists models as provider/model with the provider and a display name', async () => {
    const adapter = createOpenCodeAdapter(
      poolWith({
        providers: [{ id: 'openai', models: { 'gpt-x': { name: 'GPT X' }, plain: {} } }, { id: 'empty' }],
      }),
    )
    expect(await adapter.introspection.models('/r')).toEqual([
      { id: 'openai/gpt-x', provider: 'openai', name: 'GPT X' },
      { id: 'openai/plain', provider: 'openai', name: 'plain' },
    ])
  })

  it('discovers MCP servers through the existing OpenCode discovery', async () => {
    const adapter = createOpenCodeAdapter(poolWith({ providers: [] }))
    expect(await adapter.introspection.mcpServers('/r')).toEqual([{ name: 'docs' }])
  })

  it('reads the policy file where OpenCode deployments keep it, and nothing when absent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ct-adapter-'))
    const adapter = createOpenCodeAdapter(poolWith({ providers: [] }))
    expect(await adapter.materializer.readPolicy(dir)).toBeNull()
    await mkdir(join(dir, '.opencode'), { recursive: true })
    await writeFile(join(dir, '.opencode', 'control-tower.policy.json'), JSON.stringify({ bindingId: 'b' }))
    expect(await adapter.materializer.readPolicy(dir)).toMatchObject({ bindingId: 'b' })
  })

  it('answers "missing" when renewing where nothing was deployed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ct-adapter-'))
    const adapter = createOpenCodeAdapter(poolWith({ providers: [] }))
    const binding = { repositoryPath: dir } as Binding
    expect(await adapter.materializer.renewPolicy(binding, 'secret', null)).toBe('missing')
  })

  it('releases and stops the runtime process through the driver', async () => {
    const pool = poolWith({ providers: [] })
    const adapter = createOpenCodeAdapter(pool)
    await adapter.driver.release('/r')
    await adapter.driver.stopAll()
    expect(pool.release).toHaveBeenCalledWith('/r')
    expect(pool.stopAll).toHaveBeenCalledTimes(1)
  })
})
