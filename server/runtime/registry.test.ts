// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { RuntimeId } from '../../src/types.js'
import { createRuntimes, runtimeOf, staticRuntimes } from './registry.js'
import type { RuntimeAdapter, RuntimeDriver } from './types.js'

const driver = (): RuntimeDriver => ({
  createSession: vi.fn(),
  prompt: vi.fn(),
  collect: vi.fn(),
  usage: vi.fn(),
  abort: vi.fn(),
  release: vi.fn(),
  stopAll: vi.fn(async () => undefined),
})

const adapter = (id: RuntimeId = 'opencode'): RuntimeAdapter => ({
  id,
  driver: driver(),
  materializer: {} as RuntimeAdapter['materializer'],
  introspection: {} as RuntimeAdapter['introspection'],
})

describe('runtimeOf', () => {
  it('treats a binding recorded before runtimes existed as OpenCode', () => {
    expect(runtimeOf({})).toBe('opencode')
    expect(runtimeOf({ runtime: 'opencode' })).toBe('opencode')
  })
})

describe('createRuntimes', () => {
  it('resolves a binding to its adapter, defaulting to OpenCode', () => {
    const opencode = adapter()
    const runtimes = createRuntimes([opencode])
    expect(runtimes.forBinding({})).toBe(opencode)
    expect(runtimes.forId('opencode')).toBe(opencode)
  })

  it('names the runtime when it is not supported', () => {
    expect(() => createRuntimes([adapter()]).forId('nope' as RuntimeId)).toThrow(/Unsupported runtime "nope"/)
  })

  it('stops every adapter once', async () => {
    const a = adapter()
    await createRuntimes([a]).stopAll()
    expect(a.driver.stopAll).toHaveBeenCalledTimes(1)
  })
})

describe('staticRuntimes', () => {
  it('serves the given driver and refuses materializer and introspection use', async () => {
    const d = driver()
    const runtimes = staticRuntimes(d)
    expect(runtimes.forBinding({}).driver).toBe(d)
    await expect(runtimes.forBinding({}).materializer.deploy({} as never)).rejects.toThrow(/not available/)
    await expect(runtimes.forBinding({}).introspection.models('/r')).rejects.toThrow(/not available/)
    await runtimes.stopAll()
    expect(d.stopAll).toHaveBeenCalledTimes(1)
  })
})
