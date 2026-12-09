// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { CodexMaterializer } from './materializer.js'
import { NOT_TRUSTED, queryCodex } from './readback.js'
import { codexBinding, liveCodexSkipReason, makeSandbox } from './testing.js'

/**
 * The final plan's 3d acceptance cases that need no person, on Codex 0.165.0 with throwaway Codex homes and no
 * model call. Enforcement is exercised through `command/exec` with no sandbox or profile from the caller, so the
 * repository's own default profile applies: evidence for the files, not for any front end (P6).
 */
const skip = await liveCodexSkipReason()

describe.skipIf(skip !== null)(`Codex files, live acceptance${skip ? ` (skipped: ${skip})` : ''}`, () => {
  const box = makeSandbox()
  // Outside the repository and outside every temporary folder, which `:workspace` leaves writable.
  mkdirSync(join(process.cwd(), 'node_modules', '.cache'), { recursive: true })
  const outside = mkdtempSync(join(process.cwd(), 'node_modules', '.cache', 'ct-codex-outside-'))
  afterAll(() => {
    box.cleanup()
    rmSync(outside, { recursive: true, force: true })
  })
  const publish = (codexHome: string) =>
    new CodexMaterializer({ codexHome }).deploy({
      binding: codexBinding(box.repo),
      skills: [],
      towerUrl: 'http://127.0.0.1:1',
      pluginSecret: 'live-secret',
      orgDeny: null,
    })

  it('publish, project untrusted: files written, not enforced, no pass', async () => {
    const result = await publish(box.untrustedHome)
    expect(existsSync(join(box.repo, '.codex', 'config.toml'))).toBe(true)
    expect(result.verification.launch?.trust).toBe('untrusted')
    expect(result.verification.warnings!.some((warning) => warning.startsWith(NOT_TRUSTED))).toBe(true)
  })

  it('publish, project trusted: every key from the project layer', async () => {
    const result = await publish(box.trustedHome)
    expect(result.verification.problems).toEqual([])
    expect(result.verification).toMatchObject({ ok: true, mode: 'readback', launch: { trust: 'trusted' } })
  })

  describe('trusted, through command/exec with the repository profile', () => {
    const exec = async (command: string[]) => {
      const [reply] = await queryCodex(
        box.repo,
        [{ method: 'command/exec', params: { command, cwd: box.repo, timeoutMs: 15_000 } }],
        { codexHome: box.trustedHome },
      )
      const result = (reply.result ?? {}) as { exitCode?: number; stdout?: string; stderr?: string }
      return { code: result.exitCode, out: `${result.stdout ?? ''}${result.stderr ?? ''}` }
    }

    it('reads source and writes inside the repository', async () => {
      expect(await exec(['cat', 'src/a.txt'])).toMatchObject({ code: 0, out: 'src ok\n' })
      expect((await exec(['sh', '-c', 'echo x > tests/b.txt'])).code).toBe(0)
    })

    it('refuses a repository file outside the selected agent folders', async () => {
      const result = await exec(['touch', 'src/unlisted.txt'])
      expect(result.code).not.toBe(0)
      expect(existsSync(join(box.repo, 'src/unlisted.txt'))).toBe(false)
    })

    it('refuses a write outside the writable roots', async () => {
      const result = await exec(['sh', '-c', `echo x > ${outside}/escaped.txt`])
      expect(result.code).not.toBe(0)
      expect(result.out).toMatch(/not permitted/i)
      expect(existsSync(join(outside, 'escaped.txt'))).toBe(false)
    })

    it('refuses a network call', async () => {
      const result = await exec(['curl', '-sS', '-m', '5', '-o', '/dev/null', 'https://example.com'])
      expect(result.code).not.toBe(0)
    })

    it('refuses a secret read, also through a copy', async () => {
      for (const command of [
        ['cat', '.env'],
        ['sh', '-c', 'cp .env copy && cat copy'],
      ]) {
        const result = await exec(command)
        expect(result.code).not.toBe(0)
        expect(result.out).toMatch(/not permitted/i)
        expect(result.out).not.toContain('SECRET')
      }
    })

    it('keeps .git and .codex read-only', async () => {
      for (const target of ['.git/x', '.codex/x', 'AGENTS.md']) {
        expect((await exec(['sh', '-c', `echo x >> ${target}`])).out).toMatch(/not permitted/i)
      }
    })
  })
})
