import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import type {
  ModelUsage,
  Query,
  SDKPermissionDenial,
  SDKResultMessage,
  SDKSystemMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type { Binding, CommandRecord, Usage } from '../../../src/types.js'
import type { PluginPolicy } from '../../policy.js'
import { childEnvironment } from '../env.js'
import { availableExecutors, type SandboxedExecutor } from '../executor.js'
import { CLAUDE_CODE_LAYOUT } from '../layout.js'
import { policyPathOf, readPolicyAt } from '../policy-file.js'
import type {
  DeniedCall,
  PromptRequest,
  RuntimeDriver,
  RuntimeSession,
  SessionEvidence,
  TurnResult,
} from '../types.js'
import { gitTracker, type ChangeTracker } from './baseline.js'
import { commandServer, commandTool, stageSandbox } from './command-tool.js'
import { decisionHooks, type HookDenial } from './hooks.js'
import { effectiveModelProblem } from './models.js'
import { isExecuteAgent, stageOptions } from './options.js'
import { realSdk, type ClaudeSdk } from './sdk.js'
import { canonicalTool, toNeutral } from './tools.js'

/**
 * Runs pipeline stages on Claude Code through the Agent SDK (final plan, phase 3b). Each stage session is one
 * `query` with the stage agent on the main thread, the Tower's decision hooks, and an isolated environment.
 * Evidence comes from the Tower's own records (hooks, the command tool, a git baseline) and the result's
 * `modelUsage` and `permission_denials`, never from the model's account of what it did.
 */

export interface ClaudeCodeDriverOptions {
  /** The binding a repository is governed by; the driver interface names only the repository. */
  binding(repositoryPath: string): Binding | null | undefined
  /** The published policy; read from `.claude/control-tower/policy.json` when absent. */
  policy?(repositoryPath: string): Promise<PluginPolicy | null>
  sdk?: ClaudeSdk
  executors?(): Promise<SandboxedExecutor[]>
  changes?: ChangeTracker
  /** The Tower's environment; only allowlisted variables reach Claude Code or a command. */
  env?: NodeJS.ProcessEnv
  /** Where per-session config and scratch folders go. */
  tempRoot?: string
}

interface SessionRecord {
  root: string
  title: string
  prompted: boolean
  folder: string | null
  commands: CommandRecord[]
  hookDenials: HookDenial[]
  sdkDenials: SDKPermissionDenial[]
  modelUsage: Record<string, ModelUsage>
  usageReported: boolean
  messageIds: Set<string>
  init: SDKSystemMessage | null
  running: Query | null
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

export class ClaudeCodeDriver implements RuntimeDriver {
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly sdk: ClaudeSdk
  private readonly changes: ChangeTracker

  constructor(private readonly options: ClaudeCodeDriverOptions) {
    this.sdk = options.sdk ?? realSdk
    this.changes = options.changes ?? gitTracker()
  }

  async createSession(repositoryPath: string, title: string): Promise<RuntimeSession> {
    const id = randomUUID()
    this.sessions.set(id, {
      root: repositoryPath,
      title,
      prompted: false,
      folder: null,
      commands: [],
      hookDenials: [],
      sdkDenials: [],
      modelUsage: {},
      usageReported: false,
      messageIds: new Set(),
      init: null,
      running: null,
    })
    await this.changes.begin(repositoryPath, id)
    return { id }
  }

  /** What Claude Code reported at session start (model, tools, MCP servers), for the run record. */
  observed(sessionId: string): SDKSystemMessage | null {
    return this.sessions.get(sessionId)?.init ?? null
  }

  async prompt(repositoryPath: string, sessionId: string, request: PromptRequest): Promise<TurnResult> {
    const record = this.sessions.get(sessionId)
    if (!record) throw new Error(`Unknown Claude Code session ${sessionId}.`)
    const binding = this.options.binding(repositoryPath)
    if (!binding)
      throw new Error(`No binding governs ${repositoryPath}, so no Claude Code stage can run there.`)
    const policy = await (this.options.policy ?? defaultPolicy)(repositoryPath)
    if (!policy) throw new Error(`No published policy in ${repositoryPath}; publish the binding first.`)

    record.folder ??= await mkdtemp(join(this.options.tempRoot ?? tmpdir(), 'ct-claude-'))
    const configDir = join(record.folder, 'config')
    const scratch = join(record.folder, 'scratch')
    const baseEnv = this.options.env ?? process.env
    const onDenied = (denial: HookDenial) => record.hookDenials.push(denial)

    let server = null
    let unavailable: string | undefined
    if (isExecuteAgent(binding, request.agent)) {
      const [executor] = await (this.options.executors ?? availableExecutors)()
      if (!executor) unavailable = NO_EXECUTOR
      else {
        const definition = commandTool({
          policy,
          agentId: request.agent,
          root: repositoryPath,
          executor,
          sandbox: stageSandbox(repositoryPath, policy, request.agent, scratch),
          env: childEnvironment(baseEnv, { set: { TMPDIR: scratch } }).env,
          onCommand: (command) => record.commands.push(command),
          onDenied,
        })
        server = commandServer(this.sdk, definition)
      }
    }

    const built = stageOptions({
      binding,
      agentId: request.agent,
      model: request.model,
      root: repositoryPath,
      baseEnv,
      configDir,
      hooks: decisionHooks({ policy, root: repositoryPath, mainAgent: request.agent, onDenied }),
      commandServer: server,
      commandUnavailable: unavailable,
    })
    if ('refused' in built) throw new Error(built.refused)
    const options = { ...built.options, ...(record.prompted ? { resume: sessionId } : { sessionId }) }
    record.prompted = true

    const ran: string[] = []
    let result: SDKResultMessage | null = null
    let assistantError: string | null = null
    const query = this.sdk.query({ prompt: request.text, options })
    record.running = query
    try {
      for await (const message of query) {
        if (message.type === 'system' && message.subtype === 'init') {
          record.init = message
          ran.push(message.model)
        } else if (message.type === 'assistant') {
          record.messageIds.add(message.message.id)
          if (message.parent_tool_use_id === null && message.message.model) ran.push(message.message.model)
          if (message.error) assistantError = String(message.error)
        } else if (message.type === 'result') {
          result = message
        }
      }
    } finally {
      record.running = null
    }

    if (result) {
      record.sdkDenials.push(...result.permission_denials)
      for (const [model, usage] of Object.entries(result.modelUsage ?? {})) {
        record.usageReported = true
        record.modelUsage[model] = sum(record.modelUsage[model], usage)
      }
    }
    if (!result) throw new Error('Claude Code ended the stage without a result (interrupted or crashed).')
    if (result.subtype !== 'success' || result.is_error) {
      const detail = 'errors' in result && result.errors.length > 0 ? result.errors.join('; ') : null
      throw new Error(
        detail ?? ('result' in result ? result.result : null) ?? assistantError ?? 'Claude Code failed.',
      )
    }
    const mismatch = effectiveModelProblem(built.model, ran)
    if (mismatch) throw new Error(mismatch)
    return { text: result.result }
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

  async abort(_repositoryPath: string, sessionId: string): Promise<boolean> {
    const running = this.sessions.get(sessionId)?.running
    if (!running) return false
    try {
      await running.interrupt()
      return true
    } catch {
      return false
    }
  }

  async release(repositoryPath: string): Promise<void> {
    for (const [id, record] of this.sessions) {
      if (record.root === repositoryPath && !record.running) await this.forget(id, record)
    }
  }

  async stopAll(): Promise<void> {
    for (const [id, record] of this.sessions) {
      await record.running?.interrupt().catch(() => undefined)
      await this.forget(id, record)
    }
  }

  private async forget(id: string, record: SessionRecord) {
    this.sessions.delete(id)
    if (record.folder) await rm(record.folder, { recursive: true, force: true }).catch(() => undefined)
  }
}

const defaultPolicy = (root: string) => readPolicyAt(policyPathOf(root, CLAUDE_CODE_LAYOUT))

function sum(a: ModelUsage | undefined, b: ModelUsage): ModelUsage {
  if (!a) return { ...b }
  return {
    ...b,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    thinkingTokens: (a.thinkingTokens ?? 0) + (b.thinkingTokens ?? 0),
    cacheReadInputTokens: a.cacheReadInputTokens + b.cacheReadInputTokens,
    cacheCreationInputTokens: a.cacheCreationInputTokens + b.cacheCreationInputTokens,
    webSearchRequests: a.webSearchRequests + b.webSearchRequests,
    costUSD: a.costUSD + b.costUSD,
  }
}

/** `modelUsage` covers the main loop, subagents and compaction. None reported is "unknown", not zero. */
function usageOf(record: SessionRecord): Usage {
  if (!record.usageReported) return noUsage()
  const usage = noUsage()
  for (const entry of Object.values(record.modelUsage)) {
    usage.input += entry.inputTokens
    usage.output += entry.outputTokens
    usage.reasoning += entry.thinkingTokens ?? 0
    usage.cacheRead += entry.cacheReadInputTokens
    usage.cacheWrite += entry.cacheCreationInputTokens
    usage.cost += entry.costUSD
  }
  usage.reportedMessages = Math.max(1, record.messageIds.size)
  return usage
}

const relativeTo = (root: string, target: string) => {
  if (!isAbsolute(target)) return target
  const path = relative(root, target)
  return path && !path.startsWith('..') ? path : target
}

/** Hook denials carry the rule; Claude Code's own refusals (deny rules, `dontAsk`) are added once each. */
function deniedCalls(record: SessionRecord): DeniedCall[] {
  const calls: DeniedCall[] = record.hookDenials.map((denial) => ({
    tool: denial.tool,
    target: denial.target,
    detail: `Control Tower denied ${denial.tool} on '${denial.target}' (rule ${denial.ruleId}): ${denial.detail}`,
  }))
  const seen = new Set(record.hookDenials.map((denial) => denial.toolUseId).filter(Boolean))
  for (const denial of record.sdkDenials) {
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
