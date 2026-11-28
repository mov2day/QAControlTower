import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { Binding, CommandRecord, Usage } from '../../../src/types.js'
import type { PluginPolicy } from '../../policy.js'
import { childEnvironment } from '../env.js'
import { availableExecutors, canonicalPath, type SandboxedExecutor } from '../executor.js'
import { CLAUDE_CODE_LAYOUT } from '../layout.js'
import { whichBinary } from '../launch.js'
import { policyPathOf, readPolicyAt } from '../policy-file.js'
import type {
  DeniedCall,
  PromptRequest,
  RuntimeDriver,
  RuntimeSession,
  SessionEvidence,
  TurnResult,
} from '../types.js'
import { versionCheck } from '../versions.js'
import { gitTracker, type ChangeTracker } from './baseline.js'
import { isExecuteAgent, launchPlan } from './launch-plan.js'
import { readClaudeMcpConfigs } from './mcp-config.js'
import { allowedPluginDirs } from './plugins.js'
import { effectiveModelProblem, isFullModelId } from './models.js'
import { canonicalTool, toNeutral } from './tools.js'
import { serveTowerSocket, stageSandbox, type HookDenial } from './tower-socket.js'
import { claudeCodeVersion } from './verify.js'

/**
 * Runs pipeline stages on the person's own `claude` CLI, headless, on their Claude subscription login (final
 * plan decision 1). Each stage prompt is one `claude -p` process in its own process group, reading
 * `stream-json`. Tool calls are decided by the Tower through command hooks that fail closed; Execute runs only
 * through the Tower's MCP command server. Evidence comes from the Tower's own records (hooks, the command
 * runner, a git baseline) and the result's `modelUsage` and `permission_denials`, never from the model's
 * account of what it did.
 */

/** A started `claude` process, reduced to what the driver uses so tests can script it. */
export interface CliProcess {
  stdin: Writable
  stdout: Readable
  stderr: Readable
  /** Resolves with the exit code (null when killed by a signal). */
  done: Promise<number | null>
  /** Signals the whole process group, so hooks, MCP servers and commands stop too. */
  signal(signal: NodeJS.Signals): void
}

export type CliLauncher = (
  binary: string,
  args: string[],
  options: { cwd: string; env: Record<string, string> },
) => CliProcess

export const spawnCli: CliLauncher = (binary, args, { cwd, env }) => {
  const child = spawn(binary, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const done = new Promise<number | null>((resolve) => {
    child.on('close', (code) => resolve(code))
    child.on('error', () => resolve(null))
  })
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    done,
    signal: (signal) => {
      try {
        if (child.pid) process.kill(-child.pid, signal)
      } catch {
        child.kill(signal)
      }
    },
  }
}

export interface ClaudeCliDriverOptions {
  /** The binding a repository is governed by; the driver interface names only the repository. */
  binding(repositoryPath: string): Binding | null | undefined
  /** The published policy; read from `.claude/control-tower/policy.json` when absent. */
  policy?(repositoryPath: string): Promise<PluginPolicy | null>
  launch?: CliLauncher
  /** The `claude` binary; found on the Tower's PATH when absent. */
  binary?: string
  /** The binary's version; read with `claude --version` when absent. */
  version?(binary: string): Promise<string | null>
  executors?(): Promise<SandboxedExecutor[]>
  changes?: ChangeTracker
  /** The Tower's environment; only the base allowlist reaches `claude` or a command. */
  env?: NodeJS.ProcessEnv
  /** The Node binary that runs the Tower's hook and MCP scripts. */
  node?: string
  /** Seconds between SIGINT and SIGTERM on abort. */
  graceSeconds?: number
}

interface StreamMessage {
  type?: string
  subtype?: string
  model?: string
  parent_tool_use_id?: string | null
  message?: { id?: string; model?: string; content?: ContentBlock[] | string }
  error?: unknown
  is_error?: boolean
  result?: string
  errors?: string[]
  modelUsage?: Record<string, ModelUsageEntry>
  permission_denials?: PermissionDenial[]
}

/** The parts of an assistant or user message that describe tool calls. */
interface ContentBlock {
  type?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  tool_use_id?: string
  is_error?: boolean
}

/** What a tool call acted on, for the Inspector: the path, command, pattern or address the input names. */
export function toolTarget(input: Record<string, unknown> | undefined): string {
  for (const key of ['file_path', 'path', 'command', 'pattern', 'url', 'query']) {
    const value = input?.[key]
    if (typeof value === 'string' && value) return value
  }
  const argv = input?.argv
  return Array.isArray(argv) ? argv.join(' ') : ''
}

interface ModelUsageEntry {
  inputTokens?: number
  outputTokens?: number
  thinkingTokens?: number
  cacheReadInputTokens?: number
  cacheCreationInputTokens?: number
  costUSD?: number
}

interface PermissionDenial {
  tool_name: string
  tool_use_id: string
  tool_input: Record<string, unknown>
}

/** What `claude` reported when a session started: the model and tools it resolved. */
export interface ObservedSession {
  model: string | null
  tools: string[]
  mcpServers: string[]
  apiKeySource: string | null
  claudeCodeVersion: string | null
  /** Every model `modelUsage` named, main thread and subagents. */
  models: string[]
  /** Hooks Claude Code ran, and those that did not succeed (each one blocked its call, or was a gap). */
  hooksRun: number
  hookFailures: { hook: string; outcome: string; exitCode: number | null }[]
}

interface SessionRecord {
  root: string
  prompted: boolean
  folder: string | null
  commands: CommandRecord[]
  hookDenials: HookDenial[]
  cliDenials: PermissionDenial[]
  usage: Usage
  usageReported: boolean
  messageIds: Set<string>
  observed: ObservedSession | null
  running: CliProcess | null
  aborted: boolean
}

const noUsage = (): Usage => ({
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
  reportedMessages: 0,
})

export const NO_EXECUTOR =
  'Execute is unavailable on this machine: no sandboxed executor passed its self-test, and Claude Code stages never fall back to the model’s own shell.'

/** Socket paths are limited to about 100 bytes, so session folders live under /tmp, not $TMPDIR. */
const SESSION_ROOT = process.platform === 'win32' ? undefined : '/tmp'

export class ClaudeCliDriver implements RuntimeDriver {
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly launch: CliLauncher
  private readonly changes: ChangeTracker
  private readonly versions = new Map<string, Promise<string | null>>()

  constructor(private readonly options: ClaudeCliDriverOptions) {
    this.launch = options.launch ?? spawnCli
    this.changes = options.changes ?? gitTracker()
  }

  async createSession(repositoryPath: string, _title: string): Promise<RuntimeSession> {
    const id = randomUUID()
    this.sessions.set(id, {
      root: repositoryPath,
      prompted: false,
      folder: null,
      commands: [],
      hookDenials: [],
      cliDenials: [],
      usage: noUsage(),
      usageReported: false,
      messageIds: new Set(),
      observed: null,
      running: null,
      aborted: false,
    })
    await this.changes.begin(repositoryPath, id)
    return { id }
  }

  /** What Claude Code reported for a session, for the run record. */
  observed(sessionId: string): ObservedSession | null {
    return this.sessions.get(sessionId)?.observed ?? null
  }

  private binary(env: NodeJS.ProcessEnv): string {
    const binary = this.options.binary ?? whichBinary('claude', env.PATH)
    if (!binary) throw new Error('Claude Code (`claude`) was not found on the Tower’s PATH.')
    return binary
  }

  private async checkVersion(binary: string, root: string) {
    let version = this.versions.get(binary)
    if (!version) {
      version = (this.options.version ?? ((path) => claudeCodeVersion(root, path)))(binary)
      this.versions.set(binary, version)
    }
    const check = versionCheck('claude-code', await version)
    if (check.action === 'refuse') throw new Error(check.message ?? 'Untested Claude Code version.')
  }

  async prompt(repositoryPath: string, sessionId: string, request: PromptRequest): Promise<TurnResult> {
    const record = this.sessions.get(sessionId)
    if (!record) throw new Error(`Unknown Claude Code session ${sessionId}.`)
    const binding = this.options.binding(repositoryPath)
    if (!binding)
      throw new Error(`No binding governs ${repositoryPath}, so no Claude Code stage can run there.`)
    const policy = await (this.options.policy ?? defaultPolicy)(repositoryPath)
    if (!policy) throw new Error(`No published policy in ${repositoryPath}; publish the binding first.`)
    const baseEnv = this.options.env ?? process.env
    const binary = this.binary(baseEnv)
    await this.checkVersion(binary, repositoryPath)

    record.folder ??= await mkdtemp(join(SESSION_ROOT ?? '', 'ct-claude-'))
    const scratch = join(record.folder, 'scratch')
    await mkdir(scratch, { recursive: true })

    let commandRunner: true | { unavailable: string } = true
    let command
    if (isExecuteAgent(binding, request.agent)) {
      const [executor] = await (this.options.executors ?? availableExecutors)()
      if (!executor) commandRunner = { unavailable: NO_EXECUTOR }
      else {
        command = {
          agentId: request.agent,
          executor,
          sandbox: stageSandbox(repositoryPath, policy, request.agent, scratch),
          env: childEnvironment(baseEnv, { set: { TMPDIR: scratch } }).env,
        }
      }
    }

    const socketPath = join(record.folder, 's.sock')
    const plan = launchPlan({
      binding,
      agentId: request.agent,
      model: request.model,
      baseEnv,
      socketPath,
      sessionId,
      resume: record.prompted,
      commandRunner,
      node: this.options.node,
      mcpServers: (binding.mcpAccess ?? []).length > 0 ? await readClaudeMcpConfigs(repositoryPath) : {},
      pluginDirs: await allowedPluginDirs(binding, repositoryPath, {}, request.agent),
    })
    if ('refused' in plan) throw new Error(plan.refused)

    const socket = await serveTowerSocket({
      path: socketPath,
      policy,
      root: repositoryPath,
      mainAgent: request.agent,
      command,
    })
    record.prompted = true
    record.aborted = false

    const ran: string[] = []
    let mainModel: string | null = null
    const calls = new Map<string, { tool: string; target: string }>()
    const observe = (message: StreamMessage) => {
      const content = message.message?.content
      if (!request.onToolEvent || !Array.isArray(content)) return
      for (const block of content) {
        if (block.type === 'tool_use' && block.id && block.name) {
          const call = { tool: block.name.toLowerCase(), target: toolTarget(block.input) }
          calls.set(block.id, call)
          request.onToolEvent({ ...call, status: 'started', callId: `claude:${sessionId}:${block.id}` })
        } else if (block.type === 'tool_result' && block.tool_use_id) {
          const call = calls.get(block.tool_use_id)
          if (call) {
            request.onToolEvent({
              ...call,
              status: block.is_error ? 'failed' : 'completed',
              callId: `claude:${sessionId}:${block.tool_use_id}`,
            })
          }
        }
      }
    }
    let result: StreamMessage | null = null
    let assistantError: string | null = null
    let stderr = ''
    const child = this.launch(binary, plan.args, { cwd: repositoryPath, env: plan.env })
    record.running = child
    try {
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-4000)
      })
      child.stdin.end(request.text)
      let buffer = ''
      for await (const chunk of child.stdout) {
        buffer += chunk.toString()
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          newline = buffer.indexOf('\n')
          if (!line) continue
          let message: StreamMessage
          try {
            message = JSON.parse(line) as StreamMessage
          } catch {
            continue
          }
          if (message.type === 'system' && message.subtype === 'init') {
            const init = message as StreamMessage & {
              tools?: string[]
              mcp_servers?: { name: string }[]
              apiKeySource?: string
              claude_code_version?: string
            }
            record.observed = {
              model: init.model ?? null,
              tools: init.tools ?? [],
              mcpServers: (init.mcp_servers ?? []).map((server) => server.name),
              apiKeySource: init.apiKeySource ?? null,
              claudeCodeVersion: init.claude_code_version ?? null,
              models: record.observed?.models ?? [],
              hooksRun: record.observed?.hooksRun ?? 0,
              hookFailures: record.observed?.hookFailures ?? [],
            }
            if (init.model) ran.push(init.model)
          } else if (message.type === 'system' && message.subtype === 'hook_response' && record.observed) {
            const hook = message as StreamMessage & {
              hook_name?: string
              outcome?: string
              exit_code?: number
            }
            record.observed.hooksRun += 1
            if (hook.outcome !== 'success') {
              record.observed.hookFailures.push({
                hook: hook.hook_name ?? 'unknown',
                outcome: hook.outcome ?? 'unknown',
                exitCode: hook.exit_code ?? null,
              })
            }
          } else if (message.type === 'assistant') {
            if (message.message?.id) record.messageIds.add(message.message.id)
            if (message.parent_tool_use_id === null && message.message?.model) {
              ran.push(message.message.model)
              mainModel = message.message.model
            }
            observe(message)
          } else if (message.type === 'user') {
            observe(message)
            if (message.error) assistantError = String(message.error)
          } else if (message.type === 'result') {
            result = message
          }
        }
      }
      await child.done
    } finally {
      record.running = null
      await socket.close()
      record.hookDenials.push(...socket.denials)
      record.commands.push(...socket.commands)
    }

    if (result) {
      record.cliDenials.push(...(result.permission_denials ?? []))
      const usage = result.modelUsage ?? {}
      for (const [model, entry] of Object.entries(usage)) {
        record.usageReported = true
        addUsage(record.usage, entry)
        if (record.observed && !record.observed.models.includes(model)) record.observed.models.push(model)
      }
      // Background work (summaries, subagents) may use other Claude models; another vendor never passes.
      for (const model of Object.keys(usage)) if (!isFullModelId(model)) ran.push(model)
    }
    if (record.aborted) throw new Error('The Claude Code stage was aborted.')
    if (!result) {
      throw new Error(
        `Claude Code ended without a result${stderr.trim() ? `: ${stderr.trim().slice(-500)}` : '.'}`,
      )
    }
    if (result.subtype !== 'success' || result.is_error) {
      const detail = result.errors?.length ? result.errors.join('; ') : null
      throw new Error(detail ?? result.result ?? assistantError ?? 'Claude Code failed.')
    }
    const mismatch = effectiveModelProblem(plan.model, ran)
    if (mismatch) throw new Error(mismatch)
    const observedModel = mainModel ?? record.observed?.model ?? undefined
    return { text: result.result ?? '', ...(observedModel ? { observedModel } : {}) }
  }

  async collect(repositoryPath: string, sessionId: string): Promise<SessionEvidence> {
    const record = this.sessions.get(sessionId)
    if (!record) return { changedFiles: [], commands: [], deniedCalls: [], usage: noUsage() }
    return {
      changedFiles: await this.changes.changes(repositoryPath, sessionId).catch(() => []),
      commands: [...record.commands],
      deniedCalls: deniedCalls(record),
      usage: usageOf(record),
    }
  }

  async usage(_repositoryPath: string, sessionId: string): Promise<Usage> {
    const record = this.sessions.get(sessionId)
    return record ? usageOf(record) : noUsage()
  }

  /** SIGINT lets Claude Code stop cleanly; SIGTERM follows if it has not exited within the grace period. */
  async abort(_repositoryPath: string, sessionId: string): Promise<boolean> {
    const record = this.sessions.get(sessionId)
    const running = record?.running
    if (!record || !running) return false
    record.aborted = true
    running.signal('SIGINT')
    const grace = (this.options.graceSeconds ?? 5) * 1000
    const timer = setTimeout(() => running.signal('SIGTERM'), grace)
    void running.done.finally(() => clearTimeout(timer))
    return true
  }

  async release(repositoryPath: string): Promise<void> {
    for (const [id, record] of this.sessions) {
      if (record.root === repositoryPath && !record.running) await this.forget(id, record)
    }
  }

  async stopAll(): Promise<void> {
    for (const [id, record] of this.sessions) {
      if (record.running) {
        record.aborted = true
        record.running.signal('SIGTERM')
        await record.running.done.catch(() => null)
      }
      await this.forget(id, record)
    }
  }

  private async forget(id: string, record: SessionRecord) {
    this.sessions.delete(id)
    if (record.folder) await rm(record.folder, { recursive: true, force: true }).catch(() => undefined)
  }
}

const defaultPolicy = (root: string) => readPolicyAt(policyPathOf(root, CLAUDE_CODE_LAYOUT))

function addUsage(usage: Usage, entry: ModelUsageEntry) {
  usage.input += entry.inputTokens ?? 0
  usage.output += entry.outputTokens ?? 0
  usage.reasoning += entry.thinkingTokens ?? 0
  usage.cacheRead += entry.cacheReadInputTokens ?? 0
  usage.cacheWrite += entry.cacheCreationInputTokens ?? 0
  usage.cost += entry.costUSD ?? 0
}

/** `modelUsage` covers the main loop, subagents and compaction. None reported is "unknown", not zero. */
function usageOf(record: SessionRecord): Usage {
  if (!record.usageReported) return noUsage()
  return { ...record.usage, reportedMessages: Math.max(1, record.messageIds.size) }
}

const relativeTo = (root: string, target: string) => {
  if (!isAbsolute(target)) return target
  for (const base of [root, canonicalPath(root)]) {
    const path = relative(base, target)
    if (path && !path.startsWith('..')) return path
  }
  return target
}

/** Hook denials carry the Tower rule; Claude Code's own refusals (deny rules, `dontAsk`) are added once each. */
function deniedCalls(record: SessionRecord): DeniedCall[] {
  const calls: DeniedCall[] = record.hookDenials.map((denial) => ({
    tool: denial.tool,
    target: denial.target,
    detail: `Control Tower denied ${denial.tool} on '${denial.target}' (rule ${denial.ruleId}): ${denial.detail}`,
  }))
  const seen = new Set(record.hookDenials.map((denial) => denial.toolUseId).filter(Boolean))
  for (const denial of record.cliDenials) {
    if (seen.has(denial.tool_use_id)) continue
    seen.add(denial.tool_use_id)
    const translated = toNeutral(denial.tool_name, denial.tool_input)
    calls.push(
      translated.kind === 'decide'
        ? {
            tool: canonicalTool(translated.call),
            target: relativeTo(record.root, translated.call.target),
            detail: `Claude Code refused ${denial.tool_name} under its permission rules.`,
          }
        : { tool: denial.tool_name, target: '', detail: `Claude Code refused ${denial.tool_name}.` },
    )
  }
  return calls
}
