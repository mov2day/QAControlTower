// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createRuntimes } from '../registry.js'
import { createCodexAdapter } from './adapter.js'
import { codexVersion } from './version.js'

describe('Codex adapter', () => {
  it('has a driver stub until phase 3c', async () => {
    const adapter = createCodexAdapter()
    await expect(adapter.driver.createSession('/repo', 't')).rejects.toThrow(
      'The Codex driver arrives in phase 3c.',
    )
    await expect(adapter.driver.release('/repo')).resolves.toBeUndefined()
    await expect(adapter.driver.stopAll()).resolves.toBeUndefined()
  })

  it('is found by the registry', () => {
    const runtimes = createRuntimes([createCodexAdapter()])
    expect(runtimes.forId('codex').id).toBe('codex')
    expect(runtimes.forBinding({ runtime: 'codex' }).id).toBe('codex')
  })

  it('describes a Tower-driven launch without asking about trust', async () => {
    const launch = await createCodexAdapter({
      codexHome: '/tmp/home',
      command: 'no-such-codex',
    }).introspection.launchContext('/repo', 'tower')
    expect(launch).toMatchObject({
      runtime: 'codex',
      version: null,
      binary: null,
      configHome: '/tmp/home',
      trust: 'not-applicable',
    })
  })
})

describe('codexVersion', () => {
  it('reads the version a command prints', async () => {
    expect(await codexVersion('.', 'echo', ['codex-cli 0.165.0'])).toBe('0.165.0')
  })

  it('is null when the command is missing', async () => {
    expect(await codexVersion('.', 'no-such-codex')).toBeNull()
  })
})
