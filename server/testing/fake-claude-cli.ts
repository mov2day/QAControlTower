import { spawn } from 'node:child_process'
import { PassThrough } from 'node:stream'
import type { CliLauncher, CliProcess } from '../runtime/claude-code/cli-driver.js'
import type { TowerSettings } from '../runtime/claude-code/launch-plan.js'

/**
 * A stand-in for `claude -p --output-format stream-json` with no model. Each launch plays one scripted turn.
 * Tool calls go through the real Tower hook command from `--settings`, and `run_command` through the real
 * Tower MCP script from `--mcp-config`, so the driver's decision and Execute paths run exactly as they would
 * under Claude Code; only the model and Claude Code's own tool execution are scripted.
 */

export interface FakeToolCall {
  tool: string
  input: Record<string, unknown>
  /** Set when the call comes from a subagent. */
  agentType?: string
}

export interface FakeTurn {
  text?: string
  calls?: FakeToolCall[]
  /** Input tokens per model; absent means the result carries no `modelUsage`. */
  usage?: Record<string, number>
  /** The model the main thread's replies report; the requested model when absent. */
  model?: string
  /** Ends with an error result carrying this message. */
  error?: string
  /** Exits without a result, writing this to stderr (a crash or a login failure). */
  crash?: string
  /** Waits for a signal before finishing. */
  hang?: boolean
}

export interface FakeLaunch {
  binary: string
  args: string[]
  env: Record<string, string>
  cwd: string
  prompt: string
  signals: string[]
}

const flag = (args: string[], name: string) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

function sh(command: string, stdin: string) {
  return new Promise<{ code: number | null; stdout: string }>((resolve) => {
    const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'ignore'] })
    let stdout = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.on('close', (code) => resolve({ code, stdout }))
    child.stdin.end(stdin)
  })
}

async function callMcp(server: { command: string; args: string[] }, argv: string[]) {
  const child = spawn(server.command, server.args, { stdio: ['pipe', 'pipe', 'ignore'] })
  let stdout = ''
  child.stdout.on('data', (chunk) => (stdout += chunk))
  const done = new Promise((resolve) => child.on('close', resolve))
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'run_command', arguments: { argv } } },
  ]
  child.stdin.end(messages.map((message) => JSON.stringify(message)).join('\n') + '\n')
  await done
  return stdout
}

export class FakeClaudeCli {
  readonly launches: FakeLaunch[] = []
  private readonly turns: FakeTurn[] = []

  /** Queues the next turn; with none queued a launch replies "finished" and reports nothing. */
  next(turn: FakeTurn) {
    this.turns.push(turn)
  }

  readonly launch: CliLauncher = (binary, args, { cwd, env }) => {
    const launch: FakeLaunch = { binary, args, env, cwd, prompt: '', signals: [] }
    this.launches.push(launch)
    const turn = this.turns.shift() ?? {}
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    let release: () => void = () => undefined
    const signalled = new Promise<void>((resolve) => {
      release = resolve
    })
    stdin.on('data', (chunk) => (launch.prompt += chunk))
    const done = (async () => {
      await new Promise((resolve) => stdin.on('end', resolve))
      const sessionId = flag(args, '--session-id') ?? flag(args, '--resume') ?? 'fake'
      const model = flag(args, '--model') ?? 'unknown'
      const emit = (message: object) => stdout.write(`${JSON.stringify(message)}\n`)
      if (turn.crash) {
        stderr.end(turn.crash)
        stdout.end()
        return 1
      }
      const settings = JSON.parse(flag(args, '--settings') ?? '{}') as TowerSettings
      const mcp = JSON.parse(flag(args, '--mcp-config') ?? '{"mcpServers":{}}') as {
        mcpServers: Record<string, { command: string; args: string[] }>
      }
      emit({
        type: 'system',
        subtype: 'init',
        model,
        tools: [
          ...(flag(args, '--tools') ?? '').split(',').filter(Boolean),
          ...Object.keys(mcp.mcpServers).map((name) => `mcp__${name}__run_command`),
        ],
        mcp_servers: Object.keys(mcp.mcpServers).map((name) => ({ name, status: 'connected' })),
        apiKeySource: 'none',
        session_id: sessionId,
      })
      const denials: object[] = []
      for (const [index, call] of (turn.calls ?? []).entries()) {
        const toolUseId = `tu_${this.launches.length}_${index}`
        const hookCommand = settings.hooks?.PreToolUse?.[0]?.hooks[0]?.command
        const input = {
          hook_event_name: 'PreToolUse',
          session_id: sessionId,
          cwd,
          tool_name: call.tool,
          tool_input: call.input,
          tool_use_id: toolUseId,
          ...(call.agentType ? { agent_id: 'sub_1', agent_type: call.agentType } : {}),
        }
        const hook = hookCommand ? await sh(hookCommand, JSON.stringify(input)) : { code: 0, stdout: '' }
        const denied =
          hook.code === 2 ||
          (hook.stdout && JSON.parse(hook.stdout).hookSpecificOutput?.permissionDecision === 'deny')
        if (denied) {
          denials.push({ tool_name: call.tool, tool_use_id: toolUseId, tool_input: call.input })
          continue
        }
        emit({
          type: 'assistant',
          message: {
            id: `msg_tu_${toolUseId}`,
            model,
            content: [{ type: 'tool_use', id: toolUseId, name: call.tool, input: call.input }],
          },
          parent_tool_use_id: null,
          session_id: sessionId,
        })
        emit({
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: false }] },
          parent_tool_use_id: null,
          session_id: sessionId,
        })
        const server = /^mcp__(.+?)__/.exec(call.tool)?.[1]
        if (server && mcp.mcpServers[server]) {
          await callMcp(mcp.mcpServers[server], call.input.argv as string[])
        }
      }
      if (turn.hang) await signalled
      emit({
        type: 'assistant',
        message: {
          id: `msg_${this.launches.length}`,
          model: turn.model ?? model,
          content: [{ type: 'text', text: turn.text ?? 'finished' }],
        },
        parent_tool_use_id: null,
        session_id: sessionId,
      })
      emit({
        type: 'result',
        subtype: turn.error ? 'error_during_execution' : 'success',
        is_error: Boolean(turn.error),
        result: turn.text ?? 'finished',
        errors: turn.error ? [turn.error] : [],
        modelUsage: Object.fromEntries(
          Object.entries(turn.usage ?? {}).map(([name, tokens]) => [
            name,
            {
              inputTokens: tokens,
              outputTokens: 0,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
              webSearchRequests: 0,
              costUSD: tokens / 1e6,
            },
          ]),
        ),
        permission_denials: denials,
        session_id: sessionId,
      })
      stdout.end()
      stderr.end()
      return launch.signals.length > 0 ? 130 : 0
    })()
    const child: CliProcess = {
      stdin,
      stdout,
      stderr,
      done,
      signal: (signal) => {
        launch.signals.push(signal)
        release()
      },
    }
    return child
  }
}
