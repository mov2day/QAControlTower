import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'

/**
 * The Codex home the Tower drives Codex from. It is the Tower's own folder, never the person's `~/.codex`: the
 * driver rewrites its `config.toml` with the stage profiles, and nothing of the person's Codex setup (MCP
 * servers, providers, hooks) may apply to a Tower run. There is no fallback to `~/.codex`.
 *
 * The person signs in to it once with their own ChatGPT subscription, by running `codex login` with
 * `CODEX_HOME` set to this folder. The Tower never runs the login, never copies credentials into it, and never
 * uses an API key (decision of 31 October 2026, final plan 3c).
 */

/** `CT_CODEX_HOME`, else `codex-home` next to the Tower's database (`CT_DATA_FILE`, default `data/`). */
export function towerCodexHome(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  if (env.CT_CODEX_HOME) return env.CT_CODEX_HOME
  const dataDir = env.CT_DATA_FILE ? dirname(env.CT_DATA_FILE) : join(cwd, 'data')
  return join(dataDir, 'codex-home')
}

/** The exact command a person runs to sign the Tower in, shell-quoted. */
export function loginCommand(home: string): string {
  const quoted = `'${home.replace(/'/g, `'\\''`)}'`
  // Codex refuses a CODEX_HOME that does not exist yet, so the folder is created first.
  return `mkdir -p ${quoted} && CODEX_HOME=${quoted} codex login`
}

export interface CodexSignIn {
  signedIn: boolean
  /** For a person: what is wrong and what to run. Null when signed in. */
  message: string | null
  command: string
}

export type LoginStatus = (home: string) => { status: number | null; output: string }

/** Asks `codex login status` about the Tower's home only. Reads nothing else and changes nothing. */
export const codexLoginStatus: LoginStatus = (home) => {
  const result = spawnSync('codex', ['login', 'status'], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '', CODEX_HOME: home },
    encoding: 'utf8',
    timeout: 15_000,
  })
  if (result.error) return { status: null, output: result.error.message }
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() }
}

/** Readiness: is the Tower's Codex home signed in with a ChatGPT login? An API-key login does not count. */
export function codexSignIn(home: string, status: LoginStatus = codexLoginStatus): CodexSignIn {
  const command = loginCommand(home)
  const { status: code, output } = status(home)
  if (code === null) {
    return { signedIn: false, message: `Codex could not be asked for its sign-in state: ${output}`, command }
  }
  if (code === 0 && /chatgpt/i.test(output)) return { signedIn: true, message: null, command }
  if (code === 0) {
    return {
      signedIn: false,
      message: `The Tower's Codex home is signed in another way ("${output.split('\n')[0]}"); the Tower uses ChatGPT subscriptions only, never an API key. Sign it in with your ChatGPT account: ${command}`,
      command,
    }
  }
  return {
    signedIn: false,
    message: `Not signed in to Codex for the Tower. Run this once, in a terminal, and sign in with your ChatGPT account: ${command}`,
    command,
  }
}
