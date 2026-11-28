import { rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import type { CommandRecord } from '../../../src/types.js'
import { HARD_DENY_READ } from '../../catalog.js'
import type { PluginPolicy } from '../../policy.js'
import { decideToolCall, runAllowlistedCommand } from '../decision.js'
import { canonicalPath, type SandboxedExecutor, type StageSandbox } from '../executor.js'
import { canonicalTool, toNeutral } from './tools.js'

/**
 * The Tower end of a Claude Code stage. Claude Code runs hooks and MCP servers as separate processes; the
 * Tower's scripts (`assets/tower-hook.mjs`, `assets/tower-mcp.mjs`) forward each call here, so the decision core,
 * the sandboxed executor and the evidence stay in the Tower process. One socket per session, one JSON line per
 * request and per answer. Anything this end cannot decide is refused.
 */

export interface HookDenial {
  toolUseId: string | null
  tool: string
  target: string
  ruleId: string
  detail: string
  agentId: string
}

/** A post-tool event as Claude Code reported it, kept for the record. */
export interface HookEvent {
  event: string
  tool: string
  toolUseId: string | null
  agentId: string
  error?: string
}

export interface CommandAccess {
  agentId: string
  executor: SandboxedExecutor
  sandbox: StageSandbox
  env: Record<string, string>
  timeoutMs?: number
  outputCap?: number
}

export interface TowerSocketOptions {
  path: string
  policy: PluginPolicy
  root: string
  /** The stage agent; hook input names a subagent's type, never the main thread's. */
  mainAgent: string
  /** Present only for the Execute stage, when an executor is available. */
  command?: CommandAccess
}

export interface TowerSocket {
  path: string
  denials: HookDenial[]
  commands: CommandRecord[]
  events: HookEvent[]
  close(): Promise<void>
}

export const COMMAND_TIMEOUT_MS = 10 * 60_000
export const COMMAND_OUTPUT_CAP = 256 * 1024

const absolute = (root: string, pattern: string) =>
  pattern.startsWith('/') ? pattern : `${root.replace(/\/$/, '')}/${pattern}`

/** Execute's sandbox: write only inside the declared output folders (else the repository) and a scratch folder, no secrets, no network. */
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
  const folders = policy.commandOutputFolders ?? []
  return {
    // Declared output folders replace the whole checkout, so a test command can write evidence but not source.
    writableRoots: folders.length > 0 ? [...folders.map((folder) => absolute(root, folder)), scratch] : [root, scratch],
    deniedReads: [...new Set(patterns.map((pattern) => absolute(root, pattern)))],
    network: false,
  }
}

type Answer = Record<string, unknown>
const text = (value: unknown) => (typeof value === 'string' ? value : '')

export function handleRequest(
  options: TowerSocketOptions,
  state: Pick<TowerSocket, 'denials' | 'commands' | 'events'>,
  request: unknown,
): Promise<Answer> | Answer {
  const body = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>
  if (body.kind === 'hook') return decideHook(options, state, body.input)
  if (body.kind === 'run') return runCommand(options, state, body.argv)
  return { error: 'Unknown request.' }
}

function decideHook(
  options: TowerSocketOptions,
  state: Pick<TowerSocket, 'denials' | 'events'>,
  raw: unknown,
): Answer {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const event = text(input.hook_event_name)
  const toolName = text(input.tool_name)
  const agentId = text(input.agent_type) || options.mainAgent
  const toolUseId = text(input.tool_use_id) || null
  if (event !== 'PreToolUse') {
    state.events.push({
      event,
      tool: toolName,
      toolUseId,
      agentId,
      ...(event === 'PostToolUseFailure' ? { error: text(input.error) } : {}),
    })
    return { decision: 'allow' }
  }
  const refuse = (tool: string, target: string, ruleId: string, detail: string): Answer => {
    state.denials.push({ toolUseId, tool, target, ruleId, detail, agentId })
    return {
      decision: 'deny',
      reason: `Control Tower denied ${tool} on '${target}' (rule ${ruleId}): ${detail}`,
    }
  }
  try {
    const translated = toNeutral(toolName, input.tool_input)
    if (translated.kind === 'free') return { decision: 'allow' }
    if (translated.kind === 'unknown') {
      return refuse(toolName, '', 'TOOL-UNKNOWN', `${toolName} is not a tool the Tower knows how to govern.`)
    }
    // Claude Code reports real paths (/private/var/... for /var/... on macOS); compare like with like.
    const call =
      (translated.call.tool === 'read' || translated.call.tool === 'edit') &&
      translated.call.target.startsWith('/')
        ? { ...translated.call, target: canonicalPath(translated.call.target) }
        : translated.call
    const decision = decideToolCall(options.policy, agentId, canonicalPath(options.root), call)
    if (decision.allowed) return { decision: 'allow' }
    return refuse(canonicalTool(translated.call), decision.target, decision.ruleId, decision.detail)
  } catch (error) {
    return refuse(
      toolName || 'unknown',
      '',
      'HOOK-FAILED-CLOSED',
      `The Tower could not decide this call, so it was refused: ${(error as Error).message}`,
    )
  }
}

async function runCommand(
  options: TowerSocketOptions,
  state: Pick<TowerSocket, 'denials' | 'commands'>,
  rawArgv: unknown,
): Promise<Answer> {
  const access = options.command
  if (!access) return { refused: true, rule: 'NO-EXECUTOR', detail: 'This stage has no command runner.' }
  const argv = Array.isArray(rawArgv)
    ? rawArgv.filter((part): part is string => typeof part === 'string')
    : []
  if (argv.length === 0) return { refused: true, rule: 'EMPTY-COMMAND', detail: 'No command was given.' }
  const command = argv.join(' ')
  try {
    const { decision, result } = await runAllowlistedCommand({
      policy: options.policy,
      agentId: access.agentId,
      root: options.root,
      executor: access.executor,
      argv,
      sandbox: access.sandbox,
      env: access.env,
      timeoutMs: access.timeoutMs ?? COMMAND_TIMEOUT_MS,
      outputCap: access.outputCap ?? COMMAND_OUTPUT_CAP,
    })
    if (!result) {
      state.denials.push({
        toolUseId: null,
        tool: 'bash',
        target: decision.target,
        ruleId: decision.ruleId,
        detail: decision.detail,
        agentId: access.agentId,
      })
      return { refused: true, rule: decision.ruleId, detail: decision.detail }
    }
    state.commands.push({
      command,
      exit: result.exitCode,
      output: [result.stdout, result.stderr].filter(Boolean).join('\n'),
    })
    return {
      command,
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: result.timedOut,
      truncated: result.truncated,
      stdout: result.stdout,
      stderr: result.stderr,
    }
  } catch (error) {
    // It may or may not have run; an unknown exit code counts as a failure.
    const message = `The Tower could not run the command: ${(error as Error).message}`
    state.commands.push({ command, exit: null, output: message })
    return { command, exitCode: null, error: message }
  }
}

export async function serveTowerSocket(options: TowerSocketOptions): Promise<TowerSocket> {
  const state = { denials: [] as HookDenial[], commands: [] as CommandRecord[], events: [] as HookEvent[] }
  const connections = new Set<Socket>()
  const server: Server = createServer((socket) => {
    connections.add(socket)
    socket.on('close', () => connections.delete(socket))
    socket.on('error', () => undefined)
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
        void (async () => {
          let answer: Answer
          try {
            answer = await handleRequest(options, state, JSON.parse(line))
          } catch (error) {
            answer = { error: `Malformed request: ${(error as Error).message}` }
          }
          if (!socket.destroyed) socket.write(`${JSON.stringify(answer)}\n`)
        })()
      }
    })
  })
  await rm(options.path, { force: true })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.path, () => resolve())
  })
  return {
    path: options.path,
    ...state,
    close: async () => {
      for (const socket of connections) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(options.path, { force: true })
    },
  }
}
