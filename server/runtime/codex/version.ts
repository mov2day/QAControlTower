import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** The installed Codex version (`codex-cli 0.165.0`), or null when it cannot be run or says nothing recognisable. */
export async function codexVersion(
  cwd: string,
  command = 'codex',
  args: string[] = ['--version'],
): Promise<string | null> {
  try {
    const { stdout } = await run(command, args, { cwd, timeout: 15_000 })
    return /\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? null
  } catch {
    return null
  }
}
