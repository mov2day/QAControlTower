// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { createCodexCommandExecExecutor } from './executor-codex.js'
import { runExecutorContract } from './executor-contract.js'
import {
  availableExecutors,
  bwrapArguments,
  createBwrapExecutor,
  createSeatbeltExecutor,
  globToRegex,
  seatbeltProfile,
} from './executor.js'
import { TESTED_VERSIONS } from './versions.js'

const sandbox = {
  writableRoots: ['/repo/tests'],
  deniedReads: ['/repo/keys', '/repo/**/.env'],
  network: false,
}

describe('glob to regex', () => {
  it.each([
    ['/repo/**/.env', '/repo/.env', true],
    ['/repo/**/.env', '/repo/a/b/.env', true],
    ['/repo/**/.env', '/repo/a/.envrc', false],
    ['/repo/*.pem', '/repo/k.pem', true],
    ['/repo/*.pem', '/repo/a/k.pem', false],
    ['/repo/id_?sa', '/repo/id_rsa', true],
    ['/repo/a.b', '/repo/aXb', false],
  ])('%s matches %s: %s', (glob, path, expected) => {
    expect(new RegExp(globToRegex(glob)).test(path)).toBe(expected)
  })
})

describe('seatbelt profile', () => {
  const profile = seatbeltProfile(sandbox)

  it('denies by default and allows reads', () => {
    expect(profile.split('\n').slice(0, 2)).toEqual(['(version 1)', '(deny default)'])
    expect(profile).toContain('(allow file-read*)')
  })

  it('allows writes only under the roots and a few devices', () => {
    expect(profile).toContain('(allow file-write* (subpath "/repo/tests") (literal "/dev/null")')
  })

  it('puts every denial after every allow, since the last matching rule wins', () => {
    const lines = profile.split('\n')
    const lastAllow = Math.max(...lines.map((line, i) => (line.startsWith('(allow') ? i : -1)))
    const firstDeny = lines.findIndex((line) => line.startsWith('(deny file-read*'))
    expect(firstDeny).toBeGreaterThan(lastAllow)
    expect(profile).toContain('(deny file-read* file-write* (subpath "/repo/keys"))')
    expect(profile).toContain('(regex "^\\\\/repo\\\\/(.*/)?\\\\.env$")')
  })

  it('allows the network only when the stage has it', () => {
    expect(profile).not.toContain('network')
    expect(seatbeltProfile({ ...sandbox, network: true })).toContain('(allow network*)')
  })
})

describe('bwrap arguments', () => {
  const args = bwrapArguments(
    sandbox,
    '/repo',
    { directories: ['/repo/keys'], files: ['/repo/.env'] },
    {
      directory: '/tmp/ph/dir',
      file: '/tmp/ph/file',
    },
  )

  it('mounts the system read-only and the roots writable', () => {
    expect(args.slice(0, 3)).toEqual(['--ro-bind', '/', '/'])
    expect(args.join(' ')).toContain('--bind /repo/tests /repo/tests')
  })

  it('covers denied paths with unreadable placeholders after the writable binds', () => {
    const joined = args.join(' ')
    expect(joined).toContain('--ro-bind /tmp/ph/dir /repo/keys')
    expect(joined).toContain('--ro-bind /tmp/ph/file /repo/.env')
    expect(joined.indexOf('/tmp/ph/file')).toBeGreaterThan(joined.indexOf('--bind /repo/tests'))
  })

  it('cuts the network unless allowed, and ends with the separator', () => {
    expect(args).toContain('--unshare-net')
    expect(args.at(-1)).toBe('--')
    expect(
      bwrapArguments(
        { ...sandbox, network: true },
        '/repo',
        { directories: [], files: [] },
        {
          directory: 'd',
          file: 'f',
        },
      ),
    ).not.toContain('--unshare-net')
  })
})

describe('executor availability', () => {
  it('offers only executors that passed their self-test, and none on an unknown platform', async () => {
    expect(await availableExecutors('aix')).toEqual([])
    const here = await availableExecutors()
    for (const executor of here) expect(['tower-seatbelt', 'tower-bwrap']).toContain(executor.id)
  })

  it('offers no executor whose binary is missing', async () => {
    const { selfTest } = await import('./executor.js')
    expect(await selfTest(createSeatbeltExecutor('/nonexistent/sandbox-exec'))).toBe(false)
    expect(await selfTest(createBwrapExecutor('/nonexistent/bwrap'))).toBe(false)
  })
})

const offered = async (id: string) =>
  (await availableExecutors()).find((executor) => executor.id === id) ?? null
runExecutorContract('tower-seatbelt', () =>
  process.platform === 'darwin' ? offered('tower-seatbelt') : Promise.resolve(null),
)
runExecutorContract('tower-bwrap', () =>
  process.platform === 'linux' ? offered('tower-bwrap') : Promise.resolve(null),
)

/** Codex's own sandbox, through `command/exec`; only on the pinned Codex version, which the suite was run on. */
const codexInstalled = (() => {
  const version = spawnSync('codex', ['--version'], { encoding: 'utf8' })
  return version.status === 0 && version.stdout.trim().endsWith(TESTED_VERSIONS.codex.tested[0])
})()
runExecutorContract('codex-command-exec', async () =>
  codexInstalled ? createCodexCommandExecExecutor() : null,
)
