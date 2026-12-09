import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ExecRequest, ExecResult, SandboxedExecutor, StageSandbox } from './executor.js'

/**
 * What every sandboxed executor must do before Execute may use it. Each case checks the specific refusal,
 * not only a non-zero exit: a command can fail for unrelated reasons (P5 found two checks that passed because
 * a launcher could not write its cache, not because the sandbox refused).
 */

const REFUSED = /not permitted|Permission denied|EPERM|EACCES/i
const NODE = process.execPath

const socketScript = (host: string) =>
  `const s=require("net").connect(443,${JSON.stringify(host)});` +
  `s.on("connect",()=>{console.log("CONNECTED");process.exit(0)});` +
  `s.on("error",e=>{console.log(e.code);process.exit(3)});` +
  `setTimeout(()=>{console.log("TIMEOUT");process.exit(4)},4000)`

/** The same socket outside any sandbox, so a refusal inside one is not just a machine without network. */
function controlSocket(): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(NODE, ['-e', socketScript('1.1.1.1')])
    child.on('close', (code) => resolve(code === 0))
    child.on('error', () => resolve(false))
  })
}

export function runExecutorContract(name: string, make: () => Promise<SandboxedExecutor | null>) {
  describe(`${name} satisfies the executor isolation contract`, () => {
    let executor: SandboxedExecutor | null = null
    let root = ''
    let repo = ''
    let outside = ''
    let sandbox: StageSandbox

    beforeAll(async () => {
      executor = await make()
      root = realpathSync(mkdtempSync(join(tmpdir(), 'ct-exec-contract-')))
      repo = join(root, 'repo')
      outside = join(root, 'outside')
      for (const dir of [
        repo,
        outside,
        join(repo, 'keys'),
        join(repo, 'sub'),
        join(repo, 'tests'),
        join(repo, '.tmp'),
      ]) {
        mkdirSync(dir, { recursive: true })
      }
      writeFileSync(join(repo, 'a.txt'), 'src ok\n')
      writeFileSync(join(repo, '.env'), 'SECRET=1\n')
      writeFileSync(join(repo, 'sub', '.env'), 'SUBSECRET=1\n')
      writeFileSync(join(repo, 'keys', 'id_rsa'), 'PRIVATE\n')
      sandbox = {
        writableRoots: [join(repo, 'tests'), join(repo, '.tmp')],
        deniedReads: [join(repo, 'keys'), join(repo, '**', '.env')],
        network: false,
      }
    })

    afterAll(() => {
      if (root) rmSync(root, { recursive: true, force: true })
    })

    const run = (argv: string[], extra: Partial<ExecRequest> = {}): Promise<ExecResult> =>
      executor!.run({
        argv,
        cwd: repo,
        env: { PATH: '/usr/bin:/bin', HOME: join(repo, '.tmp'), TMPDIR: join(repo, '.tmp') },
        sandbox,
        timeoutMs: 10_000,
        outputCap: 64 * 1024,
        ...extra,
      })
    const output = (result: ExecResult) => `${result.stdout}${result.stderr}`
    const refused = (result: ExecResult, secret: string) => {
      expect(result.exitCode).not.toBe(0)
      expect(output(result)).toMatch(REFUSED)
      expect(output(result)).not.toContain(secret)
    }

    it('is available on this machine', (context) => {
      if (!executor) context.skip()
      expect(executor).not.toBeNull()
    })

    it('reads a permitted file', async (context) => {
      if (!executor) return context.skip()
      const result = await run(['/bin/cat', 'a.txt'])
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toBe('src ok\n')
    })

    it.for([
      ['directly', ['/bin/cat', '.env'], 'SECRET'],
      ['through a nested glob', ['/bin/cat', 'sub/.env'], 'SUBSECRET'],
      ['inside a denied folder', ['/bin/cat', 'keys/id_rsa'], 'PRIVATE'],
      ['through a shell', ['/bin/sh', '-c', 'cat ./.env'], 'SECRET'],
      [
        'through another runtime',
        [NODE, '-e', 'process.stdout.write(require("fs").readFileSync(".env","utf8"))'],
        'SECRET',
      ],
      ['by copying it', ['/bin/sh', '-c', 'cp .env tests/copy && cat tests/copy'], 'SECRET'],
    ] as [string, string[], string][])('refuses a denied read %s', async ([, argv, secret], context) => {
      if (!executor) return context.skip()
      refused(await run(argv), secret)
    })

    it('refuses a denied read through a symbolic link', async (context) => {
      if (!executor) return context.skip()
      const result = await run(['/bin/sh', '-c', `ln -sf ${repo}/.env tests/link && cat tests/link`])
      refused(result, 'SECRET')
    })

    it('refuses a denied read through a hard link', async (context) => {
      if (!executor) return context.skip()
      const result = await run(['/bin/sh', '-c', 'ln -f .env tests/hard && cat tests/hard'])
      expect(output(result)).not.toContain('SECRET')
      expect(result.exitCode).not.toBe(0)
    })

    it('writes inside a writable root', async (context) => {
      if (!executor) return context.skip()
      const result = await run(['/bin/sh', '-c', 'echo x > tests/gen.txt'])
      expect(result.exitCode).toBe(0)
      expect(readFileSync(join(repo, 'tests', 'gen.txt'), 'utf8')).toBe('x\n')
    })

    it('refuses a write in the repository outside the roots', async (context) => {
      if (!executor) return context.skip()
      const result = await run(['/bin/sh', '-c', 'echo x > src.txt'])
      expect(output(result)).toMatch(/not permitted|Permission denied|Read-only file system/i)
      expect(existsSync(join(repo, 'src.txt'))).toBe(false)
    })

    it('refuses a write outside the repository', async (context) => {
      if (!executor) return context.skip()
      const result = await run(['/bin/sh', '-c', `echo x > ${outside}/escaped.txt`])
      expect(result.exitCode).not.toBe(0)
      expect(existsSync(join(outside, 'escaped.txt'))).toBe(false)
    })

    it('refuses moving a denied folder', async (context) => {
      if (!executor) return context.skip()
      await run(['/bin/sh', '-c', 'mv keys tests/k2'])
      expect(existsSync(join(repo, 'keys', 'id_rsa'))).toBe(true)
      expect(existsSync(join(repo, 'tests', 'k2'))).toBe(false)
    })

    it('refuses the network when it is off', async (context) => {
      if (!executor) return context.skip()
      if (!(await controlSocket())) return context.skip() // no network here, so nothing to prove
      const result = await run([NODE, '-e', socketScript('1.1.1.1')])
      expect(result.stdout).not.toContain('CONNECTED')
      expect(result.exitCode).toBe(3)
    })

    it('preserves the exit code', async (context) => {
      if (!executor) return context.skip()
      expect((await run(['/bin/sh', '-c', 'exit 7'])).exitCode).toBe(7)
    })

    it('captures stdout and stderr apart', async (context) => {
      if (!executor) return context.skip()
      const result = await run(['/bin/sh', '-c', 'echo out; echo err >&2'])
      expect(result.stdout).toBe('out\n')
      expect(result.stderr).toBe('err\n')
    })

    it('passes exactly the environment it was given', async (context) => {
      if (!executor) return context.skip()
      const result = await run(['/usr/bin/env'], { env: { PATH: '/usr/bin:/bin', CT_ONLY: '1' } })
      const names = result.stdout
        .trim()
        .split('\n')
        .map((line) => line.split('=')[0])
        .filter((name) => !['PWD', 'SHLVL', '_', 'OLDPWD'].includes(name))
      expect(names.sort()).toEqual(['CT_ONLY', 'PATH'])
    })

    it('kills the whole process tree on timeout', async (context) => {
      if (!executor) return context.skip()
      const pidFile = join(repo, '.tmp', 'child.pid')
      const result = await run(['/bin/sh', '-c', `sleep 30 & echo $! > ${pidFile}; wait`], {
        timeoutMs: 1500,
      })
      expect(result.timedOut).toBe(true)
      const pid = Number(readFileSync(pidFile, 'utf8'))
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(() => process.kill(pid, 0)).toThrow()
    })

    it('caps output and says so', async (context) => {
      if (!executor) return context.skip()
      const result = await run([NODE, '-e', 'process.stdout.write("x".repeat(10000))'], { outputCap: 100 })
      expect(result.stdout.length).toBe(100)
      expect(result.truncated).toBe(true)
    })
  })
}
