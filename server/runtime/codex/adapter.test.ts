// @vitest-environment node
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRuntimes } from '../registry.js'
import { codexHomeOf, createCodexAdapter } from './adapter.js'
import { liveCodexSkipReason, makeSandbox } from './testing.js'
import { codexVersion } from './version.js'

describe('Codex adapter', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('uses the Tower home instead of the personal CODEX_HOME', () => {
    vi.stubEnv('CODEX_HOME', '/personal/codex')
    vi.stubEnv('CT_CODEX_HOME', '/tower/codex')
    expect(codexHomeOf()).toBe('/tower/codex')
    expect(codexHomeOf({ codexHome: '/test/codex' })).toBe('/test/codex')
  })

  it('runs stages with the Codex driver, refusing a repository with nothing published', async () => {
    const adapter = createCodexAdapter({ command: 'no-such-codex' })
    const session = await adapter.driver.createSession('/nonexistent/repo', 't')
    await expect(
      adapter.driver.prompt('/nonexistent/repo', session.id, { agent: 'research', text: 'go' }),
    ).rejects.toThrow(/No policy is deployed/)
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
  afterEach(() => vi.unstubAllEnvs())

  it('runs the version check with the Tower home, not the personal home', async () => {
    vi.stubEnv('CODEX_HOME', '/personal/9.9.9')
    vi.stubEnv('CT_CODEX_HOME', '/tower/1.2.3')
    expect(
      await codexVersion('.', process.execPath, ['-e', 'process.stdout.write(process.env.CODEX_HOME)']),
    ).toBe('1.2.3')
  })

  it('reads the version a command prints', async () => {
    expect(await codexVersion('.', 'echo', ['codex-cli 0.165.0'])).toBe('0.165.0')
  })

  it('is null when the command is missing', async () => {
    expect(await codexVersion('.', 'no-such-codex')).toBeNull()
  })
})

const skip = await liveCodexSkipReason()

describe.skipIf(skip !== null)(`Codex introspection, live${skip ? ` (skipped: ${skip})` : ''}`, () => {
  it('lists models without a model call, and reads trust for a manual launch', async () => {
    const box = makeSandbox()
    try {
      const trusted = createCodexAdapter({ codexHome: box.trustedHome }).introspection
      const models = await trusted.models(box.repo)
      expect(models.length).toBeGreaterThan(0)
      expect(models[0].provider).toBe('openai')
      await mkdir(join(box.repo, '.codex'), { recursive: true })
      await writeFile(join(box.repo, '.codex', 'config.toml'), 'model = "gpt-5.4"\n')
      expect((await trusted.launchContext(box.repo, 'manual')).trust).toBe('trusted')
      const untrusted = createCodexAdapter({
        codexHome: box.untrustedHome,
        userCodexHome: join(box.repo, 'no-user-codex-home'),
      }).introspection
      expect(await untrusted.launchContext(box.repo, 'manual')).toMatchObject({
        trust: 'untrusted',
        configHome: box.untrustedHome,
        version: '0.165.0',
      })
      expect(await untrusted.mcpServers(box.repo)).toEqual([])
    } finally {
      box.cleanup()
    }
  })
})
