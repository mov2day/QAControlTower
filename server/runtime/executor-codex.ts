import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppServerClient, spawnAppServer } from './codex/app-server.js'
import { codexConfigToml } from './codex/driver-profile.js'
import type { CommandExecParams } from './codex/protocol/v2/CommandExecParams.js'
import type { CommandExecResponse } from './codex/protocol/v2/CommandExecResponse.js'
import { canonicalPath, canonicalSandbox, type ExecResult, type SandboxedExecutor } from './executor.js'
import { whichBinary } from './launch.js'

/**
 * Runs an allowlisted command through Codex's own sandbox (`command/exec`, no thread, no model), under a
 * permission profile compiled from the stage sandbox. Each command gets a fresh, Tower-owned Codex home whose
 * only content is that profile, so nothing from the person's Codex configuration applies, and the caller's
 * profile is always passed explicitly (an explicit profile overrides any other, adapters-scoping.md §14.7).
 *
 * `command/exec` merges the requested environment into the app-server's own, so the app-server starts with
 * almost nothing and every variable it has that the request does not name is unset.
 */

const PROFILE = 'ct_exec'

/**
 * Variables Codex 0.165 adds to every sandboxed command on macOS after merging the request's environment, so
 * `null` cannot remove them. The command is started through `env -u` (which execs it, keeping its exit code)
 * so the environment is exactly the request's.
 */
const CODEX_ADDED = [
  'CODEX_SANDBOX',
  'CODEX_SANDBOX_NETWORK_DISABLED',
  'CODEX_APPLY_PATCH_PRESERVE_LINE_ENDINGS',
]
const UNSET_ADDED = ['/usr/bin/env', ...CODEX_ADDED.flatMap((name) => ['-u', name])]

export interface CodexExecutorOptions {
  /** The `codex` binary; resolved from PATH when absent. */
  binary?: string
}

export function createCodexCommandExecExecutor(options: CodexExecutorOptions = {}): SandboxedExecutor {
  return {
    id: 'codex-command-exec',
    run: async (request) => {
      const started = Date.now()
      const fail = (reason: string): ExecResult => ({
        exitCode: null,
        signal: null,
        stdout: '',
        stderr: reason,
        durationMs: Date.now() - started,
        timedOut: false,
        truncated: false,
        executor: 'codex-command-exec',
      })
      if (request.sandbox.network) {
        return fail('codex-command-exec: a stage with network access is not supported; nothing was run.')
      }
      const binary = options.binary ?? whichBinary('codex')
      if (!binary) return fail('codex-command-exec: codex is not installed; nothing was run.')
      const home = mkdtempSync(join(tmpdir(), 'ct-codex-exec-'))
      const sandbox = canonicalSandbox(request.sandbox)
      writeFileSync(join(home, 'config.toml'), codexConfigToml([{ id: PROFILE, sandbox }]))
      const serverEnv = { PATH: '/usr/bin:/bin', HOME: home }
      const client = new AppServerClient(
        spawnAppServer({ binary, codexHome: home, cwd: canonicalPath(request.cwd), env: serverEnv }),
      )
      try {
        await client.initialize()
        const env: Record<string, string | null> = { ...request.env }
        for (const name of [...Object.keys(serverEnv), 'CODEX_HOME', '__CF_USER_TEXT_ENCODING'])
          if (!(name in env)) env[name] = null
        const params: CommandExecParams = {
          command: [...UNSET_ADDED, ...request.argv],
          cwd: canonicalPath(request.cwd),
          env,
          timeoutMs: request.timeoutMs,
          outputBytesCap: request.outputCap,
          permissionProfile: PROFILE,
        }
        const result = await client.call<CommandExecResponse>('command/exec', params)
        const durationMs = Date.now() - started
        const capped = (text: string) => Buffer.byteLength(text) >= request.outputCap
        return {
          exitCode: result.exitCode,
          signal: null,
          stdout: result.stdout,
          stderr: result.stderr,
          durationMs,
          timedOut: durationMs >= request.timeoutMs,
          truncated: capped(result.stdout) || capped(result.stderr),
          executor: 'codex-command-exec',
        }
      } catch (error) {
        return fail(`codex-command-exec: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        client.close()
        rmSync(home, { recursive: true, force: true })
      }
    },
  }
}
