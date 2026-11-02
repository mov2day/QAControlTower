import { spawn, type ChildProcess } from 'node:child_process'
import { childEnvironment } from './runtime/env.js'

/** Preserve ordinary config paths but do not pass provider credentials or model overrides from the Tower. */
export const openCodeEnvironment = (base: NodeJS.ProcessEnv) =>
  childEnvironment(base, {
    allow: [
      'XDG_CONFIG_HOME',
      'XDG_DATA_HOME',
      'XDG_CACHE_HOME',
      'XDG_STATE_HOME',
      'SYSTEMROOT',
      'WINDIR',
      'COMSPEC',
      'PATHEXT',
      'TEMP',
      'TMP',
      'USERPROFILE',
      'APPDATA',
      'LOCALAPPDATA',
    ],
  }).env

export interface CliResult {
  code: number
  stdout: string
  stderr: string
}

/**
 * The OpenCode launcher is a `.cmd` shim on Windows, so it has to be spawned through
 * a shell. A shell does not escape arguments, so every argument is checked against a
 * conservative allowlist first to rule out command injection.
 */
const SAFE_ARGUMENT = /^[A-Za-z0-9._:/\@=-]+$/

export function assertSafeArguments(args: string[]): void {
  for (const argument of args) {
    if (!SAFE_ARGUMENT.test(argument)) {
      throw new Error(`Refusing to pass an unsafe argument to the OpenCode CLI: ${argument}`)
    }
  }
}

/** With `shell: true` the child is the shell, so killing it alone orphans opencode.exe. */
export function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {
      child.kill()
    })
    return
  }
  child.kill()
}

export function runOpenCode(args: string[], cwd: string, timeoutMs = 60_000): Promise<CliResult> {
  assertSafeArguments(args)
  return new Promise((resolveResult) => {
    const child = spawn('opencode', args, {
      cwd,
      env: openCodeEnvironment(process.env),
      shell: true,
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => killTree(child), timeoutMs)
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolveResult({ code: -1, stdout, stderr: error.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveResult({ code: code ?? -1, stdout, stderr })
    })
  })
}

/** CLI output can carry banner lines, so take the outermost JSON object. */
export function extractJson<T>(raw: string): T | null {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try {
    return JSON.parse(raw.slice(start, end + 1)) as T
  } catch {
    return null
  }
}

export async function openCodeVersion(cwd: string): Promise<string | null> {
  const result = await runOpenCode(['--version'], cwd, 15_000)
  const match = /\d+\.\d+\.\d+/.exec(result.stdout)
  return match ? match[0] : null
}
