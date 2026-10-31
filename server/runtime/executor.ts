import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  chmodSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'

/**
 * Runs an allowlisted command inside an operating-system sandbox that is at least as confining as the stage
 * it belongs to (final plan section 5). There is deliberately no unsandboxed implementation: a machine without
 * a working sandbox has no executor, and Execute is then unavailable rather than unconfined.
 */

export interface StageSandbox {
  /** Absolute directories the command may write under. Everything else is read-only. */
  writableRoots: string[]
  /** Absolute paths, or globs using `*` and `**`, that may be neither read nor written. */
  deniedReads: string[]
  network: boolean
}

export interface ExecRequest {
  argv: string[]
  cwd: string
  /** The whole environment; nothing is inherited. Build it with `childEnvironment`. */
  env: Record<string, string>
  sandbox: StageSandbox
  timeoutMs: number
  /** Bytes kept per stream. */
  outputCap: number
}

export interface ExecResult {
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
  durationMs: number
  timedOut: boolean
  truncated: boolean
  executor: ExecutorId
}

export type ExecutorId = 'tower-seatbelt' | 'tower-bwrap' | 'codex-command-exec'

export interface SandboxedExecutor {
  id: ExecutorId
  run(request: ExecRequest): Promise<ExecResult>
}

const isGlob = (path: string) => /[*?]/.test(path)

/** `**` crosses folders, `*` and `?` stay within one. Anchored to the whole path. */
export function globToRegex(glob: string): string {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]
    if (char === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/'
      out += slash ? '(.*/)?' : '.*'
      i += slash ? 2 : 1
    } else if (char === '*') out += '[^/]*'
    else if (char === '?') out += '[^/]'
    else out += char.replace(/[.+^${}()|[\]\\/]/g, '\\$&')
  }
  return `^${out}$`
}

/** Resolves symbolic links in the part of a path that exists, as the sandbox sees real paths (/var is /private/var on macOS). */
export function canonicalPath(path: string): string {
  const parts = path.split(sep)
  for (let end = parts.length; end > 0; end--) {
    const head = parts.slice(0, end).join(sep) || sep
    if (isGlob(head)) continue
    if (existsSync(head)) {
      const real = realpathSync(head)
      const rest = parts.slice(end)
      return rest.length ? join(real, ...rest) : real
    }
  }
  return path
}

export function canonicalSandbox(sandbox: StageSandbox): StageSandbox {
  return {
    writableRoots: sandbox.writableRoots.map(canonicalPath),
    deniedReads: sandbox.deniedReads.map(canonicalPath),
    network: sandbox.network,
  }
}

const sbplString = (value: string) => JSON.stringify(value)

/** A macOS sandbox profile for one stage. Pure; paths must already be canonical. */
export function seatbeltProfile(sandbox: StageSandbox): string {
  const denials = sandbox.deniedReads.map((path) =>
    isGlob(path)
      ? `(deny file-read* file-write* (regex ${sbplString(globToRegex(path))}))`
      : `(deny file-read* file-write* (subpath ${sbplString(path)}))`,
  )
  const roots = sandbox.writableRoots.map((root) => `(subpath ${sbplString(root)})`).join(' ')
  return [
    '(version 1)',
    '(deny default)',
    '(allow process-exec process-fork signal sysctl-read mach-lookup ipc-posix-shm iokit-open user-preference-read file-ioctl pseudo-tty)',
    '(allow file-read*)',
    `(allow file-write* ${roots} (literal "/dev/null") (literal "/dev/tty") (subpath "/dev/fd"))`,
    // In SBPL the last matching rule wins, so the denials come after every allow.
    ...denials,
    ...(sandbox.network ? ['(allow network*)'] : []),
  ].join('\n')
}

export interface ExpandedDenials {
  directories: string[]
  files: string[]
}

/** Concrete paths a denial covers now. Linux binds over files, so globs are expanded at run start. */
export function expandDenials(denied: string[], maxDepth = 8): ExpandedDenials {
  const directories: string[] = []
  const files: string[] = []
  const add = (path: string) => {
    try {
      ;(statSync(path).isDirectory() ? directories : files).push(path)
    } catch {
      // Nothing there now; nothing to hide.
    }
  }
  for (const pattern of denied) {
    if (!isGlob(pattern)) {
      add(pattern)
      continue
    }
    const segments = pattern.split('/')
    const firstWild = segments.findIndex((segment) => isGlob(segment))
    const start = segments.slice(0, firstWild).join('/') || '/'
    const matcher = new RegExp(globToRegex(pattern))
    const walk = (dir: string, depth: number) => {
      if (depth > maxDepth) return
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const path = join(dir, entry.name)
        if (matcher.test(path)) add(path)
        else if (entry.isDirectory() && !entry.isSymbolicLink()) walk(path, depth + 1)
      }
    }
    walk(start, 0)
  }
  return { directories: [...new Set(directories)], files: [...new Set(files)] }
}

/**
 * bubblewrap arguments for one stage. Pure. Denied paths are covered with unreadable placeholders, so a read
 * fails with a permission error as on macOS, instead of returning an empty file.
 */
export function bwrapArguments(
  sandbox: StageSandbox,
  cwd: string,
  denials: ExpandedDenials,
  placeholders: { directory: string; file: string },
): string[] {
  return [
    '--ro-bind',
    '/',
    '/',
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    ...sandbox.writableRoots.flatMap((root) => ['--bind', root, root]),
    ...denials.directories.flatMap((path) => ['--ro-bind', placeholders.directory, path]),
    ...denials.files.flatMap((path) => ['--ro-bind', placeholders.file, path]),
    ...(sandbox.network ? [] : ['--unshare-net']),
    '--die-with-parent',
    '--new-session',
    '--chdir',
    cwd,
    '--',
  ]
}

function capture(stream: NodeJS.ReadableStream | null, cap: number, onTruncate: () => void) {
  let text = ''
  let bytes = 0
  stream?.on('data', (chunk: Buffer) => {
    if (bytes >= cap) {
      onTruncate()
      return
    }
    const room = cap - bytes
    if (chunk.length > room) onTruncate()
    const kept = chunk.subarray(0, room)
    bytes += kept.length
    text += kept.toString('utf8')
  })
  return () => text
}

function spawnConfined(
  executor: ExecutorId,
  command: string,
  args: string[],
  request: ExecRequest,
  cleanup: () => void = () => undefined,
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const started = Date.now()
    let truncated = false
    let timedOut = false
    const child = spawn(command, args, {
      cwd: request.cwd,
      env: request.env,
      detached: true, // its own process group, so a timeout ends the whole tree
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout = capture(child.stdout, request.outputCap, () => (truncated = true))
    const stderr = capture(child.stderr, request.outputCap, () => (truncated = true))
    const timer = setTimeout(() => {
      timedOut = true
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }, request.timeoutMs)
    const finish = (exitCode: number | null, signal: string | null, error?: Error) => {
      clearTimeout(timer)
      cleanup()
      resolve({
        exitCode,
        signal,
        stdout: stdout(),
        stderr: error ? `${stderr()}${error.message}` : stderr(),
        durationMs: Date.now() - started,
        timedOut,
        truncated,
        executor,
      })
    }
    child.on('error', (error) => finish(null, null, error))
    child.on('close', (code, signal) => finish(code, signal))
  })
}

export function createSeatbeltExecutor(binary = '/usr/bin/sandbox-exec'): SandboxedExecutor {
  return {
    id: 'tower-seatbelt',
    run: (request) => {
      const profile = seatbeltProfile(canonicalSandbox(request.sandbox))
      return spawnConfined('tower-seatbelt', binary, ['-p', profile, ...request.argv], request)
    },
  }
}

export function createBwrapExecutor(binary = 'bwrap'): SandboxedExecutor {
  return {
    id: 'tower-bwrap',
    run: (request) => {
      const sandbox = canonicalSandbox(request.sandbox)
      const holder = mkdtempSync(join(tmpdir(), 'ct-bwrap-'))
      const directory = join(holder, 'denied-dir')
      const file = join(holder, 'denied-file')
      mkdirSync(directory)
      writeFileSync(file, '')
      chmodSync(directory, 0o000)
      chmodSync(file, 0o000)
      const args = bwrapArguments(sandbox, canonicalPath(request.cwd), expandDenials(sandbox.deniedReads), {
        directory,
        file,
      })
      const cleanup = () => {
        try {
          chmodSync(directory, 0o700)
          rmSync(holder, { recursive: true, force: true })
        } catch {
          // Leaving an empty placeholder in the temp folder is harmless.
        }
      }
      return spawnConfined('tower-bwrap', binary, [...args, ...request.argv], request, cleanup)
    },
  }
}

/**
 * Proves an executor confines before it is offered: a denied file must be refused with a permission error and
 * a permitted one read. Anything else, including a missing binary, means no executor.
 */
export async function selfTest(executor: SandboxedExecutor): Promise<boolean> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ct-exec-selftest-')))
  try {
    writeFileSync(join(root, 'secret'), 'SECRET\n')
    writeFileSync(join(root, 'open'), 'OPEN\n')
    const run = (file: string) =>
      executor.run({
        argv: ['/bin/cat', file],
        cwd: root,
        env: { PATH: '/usr/bin:/bin' },
        sandbox: { writableRoots: [], deniedReads: [join(root, 'secret')], network: false },
        timeoutMs: 10_000,
        outputCap: 4096,
      })
    const [denied, open] = [await run('secret'), await run('open')]
    return (
      denied.exitCode !== 0 &&
      /not permitted|Permission denied/i.test(denied.stderr) &&
      !denied.stdout.includes('SECRET') &&
      open.exitCode === 0 &&
      open.stdout.includes('OPEN')
    )
  } catch {
    return false
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const hasBinary = (name: string) => spawnSync('/bin/sh', ['-c', `command -v ${name}`]).status === 0

let cached: Promise<SandboxedExecutor[]> | null = null

/** The executors that passed their self-test on this machine. Empty means Execute cannot run here. */
export function availableExecutors(
  platform: NodeJS.Platform = process.platform,
): Promise<SandboxedExecutor[]> {
  if (cached && platform === process.platform) return cached
  const candidates: SandboxedExecutor[] = []
  if (platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) candidates.push(createSeatbeltExecutor())
  if (platform === 'linux' && hasBinary('bwrap')) candidates.push(createBwrapExecutor())
  const result = (async () => {
    const passed: SandboxedExecutor[] = []
    for (const candidate of candidates) if (await selfTest(candidate)) passed.push(candidate)
    return passed
  })()
  if (platform === process.platform) cached = result
  return result
}

/** Exposed so tests and a changed machine can re-probe. */
export function forgetExecutors() {
  cached = null
}
