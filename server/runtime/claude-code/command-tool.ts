import { tool, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import type { CommandRecord } from '../../../src/types.js'
import { HARD_DENY_READ } from '../../catalog.js'
import type { PluginPolicy } from '../../policy.js'
import { runAllowlistedCommand } from '../decision.js'
import type { SandboxedExecutor, StageSandbox } from '../executor.js'
import type { HookDenial } from './hooks.js'
import type { ClaudeSdk } from './sdk.js'
import { RUN_COMMAND, TOWER_SERVER } from './tools.js'

/**
 * Execute's only way to run anything: an in-process MCP tool that checks the allowlist, then runs the command
 * in the Tower's sandboxed executor and hands back the real exit code (adapters-scoping.md §11.1 item 1). The
 * Executer has no Bash, so a pass or fail is never read from the model's account of a shell.
 */

export const COMMAND_TIMEOUT_MS = 10 * 60_000
export const COMMAND_OUTPUT_CAP = 256 * 1024

const absolute = (root: string, pattern: string) =>
  pattern.startsWith('/') ? pattern : `${root.replace(/\/$/, '')}/${pattern}`

/** The stage's sandbox: write only inside the repository and a scratch folder, no secrets, no network. */
export function stageSandbox(
  root: string,
  policy: PluginPolicy,
  agentId: string,
  scratch: string,
): StageSandbox {
  const patterns = [
    ...HARD_DENY_READ,
    '.claude/control-tower/secret.json',
    '**/.claude/control-tower/secret.json',
    ...(policy.agents[agentId]?.read.deny ?? []),
  ]
  return {
    writableRoots: [root, scratch],
    deniedReads: [...new Set(patterns.map((pattern) => absolute(root, pattern)))],
    network: false,
  }
}

export interface CommandToolInput {
  policy: PluginPolicy
  agentId: string
  root: string
  executor: SandboxedExecutor
  sandbox: StageSandbox
  env: Record<string, string>
  onCommand(record: CommandRecord): void
  onDenied(denial: HookDenial): void
  timeoutMs?: number
  outputCap?: number
}

const reply = (payload: unknown, isError = false) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  ...(isError ? { isError: true } : {}),
})

export function commandTool(
  input: CommandToolInput,
): SdkMcpToolDefinition<{ argv: z.ZodArray<z.ZodString> }> {
  return tool(
    RUN_COMMAND,
    'Runs one allowlisted verification command in the Tower sandbox and returns its real exit code and output. Pass the command as a list of arguments, for example ["npm", "test"]. Commands that are not on your allowlist are refused and not run.',
    { argv: z.array(z.string()).min(1) },
    async ({ argv }) => {
      const command = argv.join(' ')
      try {
        const { decision, result } = await runAllowlistedCommand({
          policy: input.policy,
          agentId: input.agentId,
          root: input.root,
          executor: input.executor,
          argv,
          sandbox: input.sandbox,
          env: input.env,
          timeoutMs: input.timeoutMs ?? COMMAND_TIMEOUT_MS,
          outputCap: input.outputCap ?? COMMAND_OUTPUT_CAP,
        })
        if (!result) {
          input.onDenied({
            toolUseId: null,
            tool: 'bash',
            target: decision.target,
            ruleId: decision.ruleId,
            detail: decision.detail,
            agentId: input.agentId,
          })
          return reply({ refused: true, rule: decision.ruleId, detail: decision.detail }, true)
        }
        const output = [result.stdout, result.stderr].filter(Boolean).join('\n')
        input.onCommand({ command, exit: result.exitCode, output })
        return reply({
          command,
          exitCode: result.exitCode,
          signal: result.signal,
          timedOut: result.timedOut,
          truncated: result.truncated,
          stdout: result.stdout,
          stderr: result.stderr,
        })
      } catch (error) {
        // The command may or may not have run; its exit code is unknown, which Execute treats as a failure.
        const message = `The Tower could not run the command: ${(error as Error).message}`
        input.onCommand({ command, exit: null, output: message })
        return reply({ command, exitCode: null, error: message }, true)
      }
    },
  )
}

export function commandServer(sdk: ClaudeSdk, definition: ReturnType<typeof commandTool>) {
  return sdk.createSdkMcpServer({ name: TOWER_SERVER, version: '1', tools: [definition] })
}
