import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { Binding, CommandRecord, LaunchContext, Usage } from '../../../src/types.js'
import type { PluginPolicy } from '../../policy.js'
import { decideToolCall, runAllowlistedCommand } from '../decision.js'
import { childEnvironment } from '../env.js'
import { createCodexCommandExecExecutor } from '../executor-codex.js'
import type { SandboxedExecutor } from '../executor.js'
import { describeLaunch, whichBinary } from '../launch.js'
import type {
  ChangedFile,
  DeniedCall,
  PromptRequest,
  RuntimeToolEvent,
  RuntimeDriver,
  RuntimeSession,
  SessionEvidence,
  TurnResult,
} from '../types.js'
import { AppServerClient, spawnAppServer, type Transport } from './app-server.js'
import { codexAgentInstructions } from './compile.js'
import { codexSignIn, towerCodexHome, type CodexSignIn } from './driver-home.js'
import { codexConfigToml, profileId, stageSandbox } from './driver-profile.js'
import type { AskForApproval } from './protocol/v2/AskForApproval.js'
import type { CommandExecutionRequestApprovalParams } from './protocol/v2/CommandExecutionRequestApprovalParams.js'
import type { DynamicToolCallParams } from './protocol/v2/DynamicToolCallParams.js'
import type { DynamicToolCallResponse } from './protocol/v2/DynamicToolCallResponse.js'
import type { DynamicToolSpec } from './protocol/v2/DynamicToolSpec.js'
import type { FileChangeRequestApprovalParams } from './protocol/v2/FileChangeRequestApprovalParams.js'
import type { ItemCompletedNotification } from './protocol/v2/ItemCompletedNotification.js'
import type { ItemStartedNotification } from './protocol/v2/ItemStartedNotification.js'
import type { ThreadStartParams } from './protocol/v2/ThreadStartParams.js'
import type { ThreadStartResponse } from './protocol/v2/ThreadStartResponse.js'
import type { ThreadTokenUsageUpdatedNotification } from './protocol/v2/ThreadTokenUsageUpdatedNotification.js'
import type { TokenUsageBreakdown } from './protocol/v2/TokenUsageBreakdown.js'
import type { Turn } from './protocol/v2/Turn.js'
import type { TurnCompletedNotification } from './protocol/v2/TurnCompletedNotification.js'
import type { TurnStartParams } from './protocol/v2/TurnStartParams.js'
import type { TurnSteerParams } from './protocol/v2/TurnSteerParams.js'
import type { TurnStartResponse } from './protocol/v2/TurnStartResponse.js'

/**
 * Runs pipeline stages on `codex app-server` with the Tower as the approver (final plan 3c; evidence in
 * adapters-scoping.md §15.1). Each stage is its own thread, and every turn carries the stage's permission
 * profile, compiled from the signed policy: `:read-only` plus the agent's denied reads, so the sandbox refuses
 * secrets and every file edit becomes an approval request decided per path by the shared decision core.
 *
 * Codex asks about a command only to run it outside the sandbox ("retry without sandbox?"); those requests
 * are always declined, whatever the allowlist says. Execute never uses the model's own shell: Execute agents
 * get one Tower tool, `ct_run_command`, which checks the allowlist and runs the command in a sandboxed executor,
 * and only those results count as Execute's commands.
 */

export const RUN_COMMAND_TOOL = 'ct_run_command'

/** Added to an Execute agent's instructions, which speak of running commands without naming a tool. */
export const RUN_COMMAND_NOTE = `Run each command with the ${RUN_COMMAND_TOOL} tool, one command per call and without shell operators. It runs the command in the Tower's sandbox and returns the real exit code; commands run in your own shell do not count.`

/** Ask for every category, so requests reach the Tower rather than being settled by Codex. */
export const APPROVALS: AskForApproval = {
  granular: {
    sandbox_approval: true,
    rules: true,
    skill_approval: true,
    request_permissions: true,
    mcp_elicitations: true,
  },
}

/**
 * How many times one session is told why a patch was declined. Codex approves or declines a patch whole, so a
 * patch that mixes an allowed path with a refused one loses the allowed part too; the stage is told which part
 * it may send again. The cap keeps a model that keeps trying refused paths from looping on it.
 */
export const MAX_DECLINE_EXPLANATIONS = 3

export interface CodexDriverOptions {
  /** The signed policy deployed in the repository; null means nothing was published, and nothing runs. */
  policyFor(repositoryPath: string): Promise<PluginPolicy | null>
  /**
   * The binding a repository is governed by. The policy carries rules only, so each stage's instructions come
   * from here; a stage without a binding does not start.
   */
  binding(repositoryPath: string): Binding | null | undefined
  /**
   * Plugins this repository allowed, made ready in the Tower's home just before its server starts and written into
   * the home's config. Absent: none is loaded.
   */
  plugins?(repositoryPath: string): Promise<{ id: string; marketplace: string; source: string }[]>
  /**
   * The Tower's own Codex home, signed in once by the person (`driver-home.ts`); defaults to
   * `towerCodexHome()`. The driver rewrites its `config.toml`. Never `~/.codex`, and there is no fallback to it.
   */
  codexHome?: string
  /** Readiness of that home; defaults to `codex login status` against it. Nothing runs until it is signed in. */
  signIn?(home: string): CodexSignIn
  /** Starts the app-server; defaults to `codex app-server` with an allowlisted environment. */
  connect?(repositoryPath: string, codexHome: string): Transport
  /** Runs Execute's commands; defaults to Codex's own sandbox through `command/exec`. */
  executor?: SandboxedExecutor
  /** Agents whose stage is Execute. */
  executeAgents?: string[]
  /** Model when the prompt names none; null lets Codex choose. */
  model?: string | null
  /** The installed Codex version, for launch contexts. */
  version?: string | null
  commandTimeoutMs?: number
  commandOutputCap?: number
}

interface Waiter {
  turnId: string | null
  resolve(turn: Turn): void
  reject(error: Error): void
}

interface Session {
  id: string
  repositoryPath: string
  title: string
  agent: string | null
  threadId: string | null
  turnId: string | null
  waiter: Waiter | null
  replies: string[]
  announced: Map<string, string[]>
  changed: ChangedFile[]
  commands: CommandRecord[]
  denied: DeniedCall[]
  usage: TokenUsageBreakdown | null
  usageReports: number
  /** Times this session was told why a patch was declined. */
  explained: number
  launch: LaunchContext | null
  scratch: string | null
  onToolEvent?: (event: RuntimeToolEvent) => void
}

interface Server {
  client: AppServerClient
  ready: Promise<void>
  policy: PluginPolicy
  codexHome: string
}

const runCommandTool = (patterns: string[]): DynamicToolSpec => ({
  type: 'function',
  name: RUN_COMMAND_TOOL,
  description:
    'Runs one verification command in the Tower sandbox and returns its real exit code and output. This is the only way to run commands in this stage; a command outside the allowlist is refused without running.' +
    (patterns.length ? ` Allowed commands: ${patterns.join(', ')}.` : ''),
  inputSchema: {
    type: 'object',
    properties: { command: { type: 'string', description: 'The command line, without shell operators.' } },
    required: ['command'],
    additionalProperties: false,
  },
})

/** Splits a command line into argv. Quotes group words; shell operators are refused, as there is no shell. */
export function commandArgv(line: string): string[] | null {
  if (/[;&|<>`$\\\n\r]/.test(line)) return null
  const argv: string[] = []
  for (const match of line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) argv.push(match[1] ?? match[2] ?? match[3])
  return argv.length ? argv : null
}

const modelId = (model: string | null | undefined) => (model ? model.replace(/^openai\//, '') : null)
const observedCallId = (threadId: string, itemId: string) =>
  `codex_${createHash('sha256')
    .update(JSON.stringify([threadId, itemId]))
    .digest('hex')}`

function usageOf(total: TokenUsageBreakdown | null, reports: number): Usage {
  if (!total)
    return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0, reportedMessages: 0 }
  return {
    input: total.inputTokens - total.cachedInputTokens,
    output: total.outputTokens,
    reasoning: total.reasoningOutputTokens,
    cacheRead: total.cachedInputTokens,
    cacheWrite: total.cacheWriteInputTokens,
    // Codex reports tokens only; 0 is `Usage`'s "the runtime reported none", not a price.
    cost: 0,
    reportedMessages: reports,
  }
}

export class CodexDriver implements RuntimeDriver {
  private readonly servers = new Map<string, Server>()
  private readonly sessions = new Map<string, Session>()
  private readonly byThread = new Map<string, Session>()
  private readonly executeAgents: Set<string>
  /** Profiles of every repository started, so rewriting the shared config never drops a running one's. */
  private readonly profiles = new Map<string, { id: string; sandbox: ReturnType<typeof stageSandbox> }[]>()

  constructor(private readonly options: CodexDriverOptions) {
    this.executeAgents = new Set(options.executeAgents ?? ['executer'])
  }

  async createSession(repositoryPath: string, title: string): Promise<RuntimeSession> {
    const id = `codex_${randomUUID()}`
    this.sessions.set(id, {
      id,
      repositoryPath,
      title,
      agent: null,
      threadId: null,
      turnId: null,
      waiter: null,
      replies: [],
      announced: new Map(),
      changed: [],
      commands: [],
      denied: [],
      usage: null,
      usageReports: 0,
      explained: 0,
      launch: null,
      scratch: null,
    })
    return { id }
  }

  async prompt(repositoryPath: string, sessionId: string, request: PromptRequest): Promise<TurnResult> {
    const session = this.session(sessionId)
    const server = await this.server(repositoryPath)
    if (!server.policy.agents[request.agent]) {
      throw new Error(
        `Agent "${request.agent}" is not part of this repository's policy; nothing was sent to Codex.`,
      )
    }
    const model = modelId(request.model) ?? modelId(this.options.model)
    if (!session.threadId || session.agent !== request.agent) {
      await this.startThread(server, session, request.agent, model)
    }
    session.onToolEvent = request.onToolEvent
    session.replies = []
    const completed = new Promise<Turn>((resolve, reject) => {
      session.waiter = { turnId: null, resolve, reject }
    })
    const params: TurnStartParams = {
      threadId: session.threadId!,
      input: [{ type: 'text', text: request.text, text_elements: [] }],
      cwd: repositoryPath,
      approvalPolicy: APPROVALS,
      // Always the stage's own profile: an explicit profile overrides any other (adapters-scoping.md §14.7).
      permissions: profileId(request.agent, repositoryPath),
      ...(model ? { model } : {}),
    }
    try {
      const started = await server.client.call<TurnStartResponse>('turn/start', params)
      session.turnId = started.turn.id
      if (session.waiter) session.waiter.turnId = started.turn.id
    } catch (error) {
      session.waiter = null
      session.onToolEvent = undefined
      throw error
    }
    let turn: Turn
    try {
      turn = await completed
    } finally {
      session.onToolEvent = undefined
    }
    session.turnId = null
    if (turn.status === 'failed') throw new Error(turn.error?.message ?? 'Codex reported a failed turn.')
    if (turn.status === 'interrupted') throw new Error('The Codex turn was interrupted.')
    const fromTurn = turn.items.filter((item) => item.type === 'agentMessage').map((item) => item.text)
    const replies = session.replies.length ? session.replies : fromTurn
    return { text: replies.at(-1) ?? '' }
  }

  async collect(_repositoryPath: string, sessionId: string): Promise<SessionEvidence> {
    const session = this.sessions.get(sessionId)
    if (!session) return { changedFiles: [], commands: [], deniedCalls: [], usage: usageOf(null, 0) }
    return {
      changedFiles: [...session.changed],
      commands: [...session.commands],
      deniedCalls: [...session.denied],
      usage: usageOf(session.usage, session.usageReports),
    }
  }

  async usage(_repositoryPath: string, sessionId: string): Promise<Usage> {
    const session = this.sessions.get(sessionId)
    return usageOf(session?.usage ?? null, session?.usageReports ?? 0)
  }

  async abort(repositoryPath: string, sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId)
    const server = this.servers.get(repositoryPath)
    if (!session?.threadId || !session.turnId || !server) return false
    try {
      await server.client.call('turn/interrupt', { threadId: session.threadId, turnId: session.turnId })
      return true
    } catch {
      return false
    }
  }

  async release(repositoryPath: string): Promise<void> {
    const server = this.servers.get(repositoryPath)
    this.servers.delete(repositoryPath)
    server?.client.close()
  }

  async stopAll(): Promise<void> {
    for (const path of [...this.servers.keys()]) await this.release(path)
  }

  /** How the thread behind a session was started; null before its first prompt. */
  launchFor(sessionId: string): LaunchContext | null {
    return this.sessions.get(sessionId)?.launch ?? null
  }

  private session(sessionId: string): Session {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error(`Unknown Codex session ${sessionId}.`)
    return session
  }

  private server(repositoryPath: string): Promise<Server> {
    const existing = this.servers.get(repositoryPath)
    if (existing) return existing.ready.then(() => existing)
    return this.startServer(repositoryPath)
  }

  private async startServer(repositoryPath: string): Promise<Server> {
    const policy = await this.options.policyFor(repositoryPath)
    if (!policy) throw new Error('No policy is deployed in this repository, so no Codex stage can run.')
    const codexHome = this.options.codexHome ?? towerCodexHome()
    const signIn = (this.options.signIn ?? codexSignIn)(codexHome)
    if (!signIn.signedIn) throw new Error(signIn.message ?? 'Not signed in to Codex for the Tower.')
    mkdirSync(codexHome, { recursive: true })
    this.profiles.set(
      repositoryPath,
      Object.keys(policy.agents).map((agent) => ({
        id: profileId(agent, repositoryPath),
        sandbox: stageSandbox(policy, agent, repositoryPath),
      })),
    )
    const plugins = (await this.options.plugins?.(repositoryPath)) ?? []
    writeFileSync(join(codexHome, 'config.toml'), codexConfigToml([...this.profiles.values()].flat(), plugins))
    const transport =
      this.options.connect?.(repositoryPath, codexHome) ??
      spawnAppServer({ codexHome, cwd: repositoryPath, env: childEnvironment(process.env).env })
    const client = new AppServerClient(transport, {
      onRequest: (method, params) => this.answer(method, params),
      onNotification: (method, params) => this.observe(method, params),
      onClose: (reason) => this.serverClosed(repositoryPath, reason),
    })
    const server: Server = { client, policy, codexHome, ready: client.initialize().then(() => undefined) }
    this.servers.set(repositoryPath, server)
    try {
      await server.ready
    } catch (error) {
      this.servers.delete(repositoryPath)
      throw error
    }
    return server
  }

  private async startThread(server: Server, session: Session, agent: string, model: string | null) {
    const execute = this.executeAgents.has(agent)
    const binding = this.options.binding(session.repositoryPath)
    if (!binding) {
      throw new Error(`No binding governs ${session.repositoryPath}, so no Codex stage can run there.`)
    }
    const prompt = codexAgentInstructions(binding, agent)
    if (prompt === null) {
      throw new Error(`Agent "${agent}" is not active in this binding; nothing was sent to Codex.`)
    }
    // A stage thread is not a Codex subagent, so `.codex/agents/<id>.toml` is never applied to it: the agent's
    // instructions have to travel with the thread.
    const instructions = [
      prompt,
      execute ? RUN_COMMAND_NOTE : null,
      editInstructions(server.policy.agents[agent]?.edit),
    ]
      .filter(Boolean)
      .join('\n\n')
    const params: ThreadStartParams = {
      cwd: session.repositoryPath,
      approvalPolicy: APPROVALS,
      permissions: profileId(agent, session.repositoryPath),
      ephemeral: true,
      config: { features: { multi_agent: false } },
      ...(instructions ? { developerInstructions: instructions } : {}),
      ...(model ? { model } : {}),
      ...(execute ? { dynamicTools: [runCommandTool(server.policy.agents[agent].bash.allow)] } : {}),
    }
    const started = await server.client.call<ThreadStartResponse>('thread/start', params)
    if (session.threadId) this.byThread.delete(session.threadId)
    session.threadId = started.thread.id
    session.agent = agent
    this.byThread.set(started.thread.id, session)
    session.launch = describeLaunch({
      runtime: 'codex',
      version: this.options.version ?? null,
      binary: this.options.connect ? null : whichBinary('codex'),
      launchPath: 'tower',
      cwd: session.repositoryPath,
      configHome: server.codexHome,
      // The Tower passes every setting itself; the repository's own .codex/ is not what governs this thread.
      trust: 'not-applicable',
    })
  }

  /**
   * Tells the running turn why its patch was declined and which of its paths it may send again on their own.
   * Sent after the decline is answered; a turn that already ended simply misses it. Never says more than the
   * refusal reasons the Tower recorded anyway.
   */
  private explainDecline(
    server: Server,
    session: Session,
    refused: { path: string; reason: string }[],
    permitted: string[],
  ) {
    const { threadId, turnId } = session
    if (!threadId || !turnId || session.explained >= MAX_DECLINE_EXPLANATIONS) return
    session.explained += 1
    const text = [
      'The Tower declined your last patch as a whole, so none of it was applied.',
      `Refused: ${refused.map((entry) => `${entry.path} (${entry.reason})`).join('; ')}. Do not try these again.`,
      permitted.length
        ? `These paths in it are allowed: ${permitted.join(', ')}. Apply those changes again in a separate patch that leaves the refused paths out.`
        : 'Nothing in it was allowed.',
    ].join(' ')
    const params: TurnSteerParams = {
      threadId,
      expectedTurnId: turnId,
      input: [{ type: 'text', text, text_elements: [] }],
    }
    setTimeout(() => {
      server.client.call('turn/steer', params).catch(() => undefined)
    }, 0)
  }

  private serverClosed(repositoryPath: string, reason: string) {
    this.servers.delete(repositoryPath)
    for (const session of this.sessions.values()) {
      if (session.repositoryPath !== repositoryPath || !session.waiter) continue
      session.waiter.reject(new Error(reason))
      session.waiter = null
    }
  }

  private observe(method: string, params: unknown) {
    switch (method) {
      case 'item/started': {
        const { item, threadId } = params as ItemStartedNotification
        const session = this.byThread.get(threadId)
        if (session && item.type === 'commandExecution') {
          session.onToolEvent?.({
            tool: 'bash',
            target: item.command,
            status: 'started',
            callId: observedCallId(threadId, item.id),
          })
        }
        if (session && item.type === 'mcpToolCall') {
          session.onToolEvent?.({
            tool: 'mcp',
            target: `${item.server}/${item.tool}`,
            status: 'started',
            callId: observedCallId(threadId, item.id),
            enforcement: 'unknown',
          })
        }
        if (session && item.type === 'fileChange') {
          session.announced.set(
            item.id,
            item.changes.flatMap((change) =>
              change.kind.type === 'update' && change.kind.move_path
                ? [change.path, resolve(session.repositoryPath, change.kind.move_path)]
                : [change.path],
            ),
          )
        }
        return
      }
      case 'item/completed': {
        const { item, threadId } = params as ItemCompletedNotification
        const session = this.byThread.get(threadId)
        if (!session) return
        if (item.type === 'mcpToolCall' && item.status !== 'inProgress') {
          session.onToolEvent?.({
            tool: 'mcp',
            target: `${item.server}/${item.tool}`,
            status: item.status === 'completed' ? 'completed' : 'failed',
            callId: observedCallId(threadId, item.id),
            enforcement: 'unknown',
          })
        }
        if (item.type === 'commandExecution' && item.status !== 'inProgress') {
          session.onToolEvent?.({
            tool: 'bash',
            target: item.command,
            status:
              item.status === 'declined'
                ? 'denied'
                : item.status === 'completed' && item.exitCode === 0
                  ? 'completed'
                  : 'failed',
            callId: observedCallId(threadId, item.id),
            exitCode: item.exitCode,
            exitSource: item.exitCode === null ? 'unknown' : 'runtime',
            enforcement: item.status === 'declined' ? 'unknown' : 'runtime-sandbox',
          })
        }
        if (item.type === 'fileChange' && item.status === 'completed') {
          for (const change of item.changes) {
            session.onToolEvent?.({
              tool: 'edit',
              target: relative(session.repositoryPath, change.path) || change.path,
              status: 'completed',
            })
          }
        }
        if (item.type === 'agentMessage') session.replies.push(item.text)
        if (item.type === 'commandExecution' && item.status !== 'declined') {
          // The model's own shell never counts for Execute: its verdict comes from the Tower tool only.
          if (!this.executeAgents.has(session.agent ?? '')) {
            session.commands.push({
              command: item.command,
              exit: item.exitCode,
              output: item.aggregatedOutput ?? '',
              exitSource: item.exitCode === null ? 'unknown' : 'runtime',
              enforcement: 'runtime-sandbox',
            })
          }
        }
        if (item.type === 'fileChange' && item.status === 'completed') {
          for (const change of item.changes) {
            session.changed.push({
              file: relative(session.repositoryPath, change.path) || change.path,
              status: change.kind.type === 'update' && change.kind.move_path ? 'delete' : change.kind.type,
              patch: change.diff,
            })
            if (change.kind.type === 'update' && change.kind.move_path) {
              session.changed.push({
                file: relative(session.repositoryPath, resolve(session.repositoryPath, change.kind.move_path)),
                status: 'add',
                patch: change.diff,
              })
            }
          }
        }
        return
      }
      case 'thread/tokenUsage/updated': {
        const { threadId, tokenUsage } = params as ThreadTokenUsageUpdatedNotification
        const session = this.byThread.get(threadId)
        if (!session) return
        session.usage = tokenUsage.total
        session.usageReports += 1
        return
      }
      case 'turn/completed': {
        const { threadId, turn } = params as TurnCompletedNotification
        const session = this.byThread.get(threadId)
        const waiter = session?.waiter
        if (!waiter || (waiter.turnId && waiter.turnId !== turn.id)) return
        session.waiter = null
        waiter.resolve(turn)
        return
      }
    }
  }

  private async answer(method: string, params: unknown): Promise<unknown> {
    const threadId = (params as { threadId?: string } | null)?.threadId
    const session = threadId ? this.byThread.get(threadId) : undefined
    const server = session ? this.servers.get(session.repositoryPath) : undefined
    const refuse = (tool: string, target: string, detail: string) =>
      session?.denied.push({ tool, target, detail })

    switch (method) {
      case 'item/fileChange/requestApproval': {
        const request = params as FileChangeRequestApprovalParams
        if (!session || !server) return { decision: 'decline' }
        if (request.grantRoot != null) {
          refuse('edit', request.grantRoot, 'The Tower approves individual file changes only.')
          return { decision: 'decline' }
        }
        const paths = session.announced.get(request.itemId) ?? []
        if (!paths.length) {
          refuse('edit', '(unknown)', 'Codex asked to change files it had not announced; declined.')
          return { decision: 'decline' }
        }
        const refused: { path: string; reason: string }[] = []
        const permitted: string[] = []
        for (const path of paths) {
          const decision = decideToolCall(server.policy, session.agent!, session.repositoryPath, {
            tool: 'edit',
            target: path,
          })
          const shown = relative(session.repositoryPath, path) || path
          if (decision.allowed) permitted.push(shown)
          else {
            refused.push({ path: shown, reason: `${decision.ruleId}: ${decision.detail}` })
            refuse('edit', shown, `${decision.ruleId}: ${decision.detail}`)
          }
        }
        if (refused.length === 0) return { decision: 'accept' }
        this.explainDecline(server, session, refused, permitted)
        return { decision: 'decline' }
      }
      case 'item/commandExecution/requestApproval': {
        const request = params as CommandExecutionRequestApprovalParams
        const command = request.command ?? '(unknown command)'
        const allowlist =
          session && server
            ? decideToolCall(server.policy, session.agent!, session.repositoryPath, {
                tool: 'shell',
                target: command,
              })
            : null
        refuse(
          'shell',
          command,
          `SANDBOX-ESCALATION: Codex asked to run this outside the stage sandbox${request.reason ? ` (${request.reason})` : ''}; the Tower never allows that.` +
            (allowlist
              ? ` Allowlist alone: ${allowlist.allowed ? 'allowed' : 'refused'} (${allowlist.ruleId}).`
              : ''),
        )
        return { decision: 'decline' }
      }
      case 'item/tool/call':
        return this.runTool(session, server, params as DynamicToolCallParams)
      case 'item/permissions/requestApproval':
        refuse(
          'permissions',
          'additional permissions',
          'Codex asked for more permissions; the Tower grants none.',
        )
        return { permissions: {}, scope: 'turn' }
      case 'item/tool/requestUserInput':
        return { answers: {} }
      case 'mcpServer/elicitation/request':
        return { action: 'decline', content: null, _meta: null }
      case 'applyPatchApproval':
      case 'execCommandApproval':
        refuse(
          method === 'applyPatchApproval' ? 'edit' : 'shell',
          '(legacy request)',
          'Legacy approval; declined.',
        )
        return { decision: 'denied' }
      default:
        throw new Error(`The Tower does not answer ${method}.`)
    }
  }

  private async runTool(
    session: Session | undefined,
    server: Server | undefined,
    call: DynamicToolCallParams,
  ): Promise<DynamicToolCallResponse> {
    const reply = (text: string, success: boolean): DynamicToolCallResponse => ({
      contentItems: [{ type: 'inputText', text }],
      success,
    })
    if (
      !session ||
      !server ||
      call.tool !== RUN_COMMAND_TOOL ||
      !this.executeAgents.has(session.agent ?? '')
    ) {
      return reply(`Unknown tool ${call.tool}.`, false)
    }
    const line = String((call.arguments as { command?: unknown } | null)?.command ?? '').trim()
    const argv = commandArgv(line)
    if (!argv) {
      session.denied.push({
        tool: 'shell',
        target: line,
        detail: 'SHELL-SYNTAX: run one command without shell operators.',
      })
      return reply(
        'Refused: run one command without shell operators (; & | < > $ `). Nothing was run.',
        false,
      )
    }
    session.scratch ??= mkdtempSync(join(tmpdir(), 'ct-codex-execute-'))
    const { decision, result } = await runAllowlistedCommand({
      policy: server.policy,
      agentId: session.agent!,
      root: session.repositoryPath,
      executor: this.options.executor ?? createCodexCommandExecExecutor(),
      argv,
      sandbox: stageSandbox(server.policy, session.agent!, session.repositoryPath, [session.scratch]),
      env: childEnvironment(process.env, { set: { TMPDIR: session.scratch, HOME: session.scratch } }).env,
      timeoutMs: this.options.commandTimeoutMs ?? 10 * 60_000,
      outputCap: this.options.commandOutputCap ?? 256 * 1024,
    })
    if (!result) {
      session.denied.push({ tool: 'shell', target: line, detail: `${decision.ruleId}: ${decision.detail}` })
      return reply(`Refused by the Tower (${decision.ruleId}): ${decision.detail} Nothing was run.`, false)
    }
    const output = `${result.stdout}${result.stderr}`
    session.commands.push({
      command: line,
      exit: result.exitCode,
      output,
      exitSource: result.exitCode === null ? 'unknown' : 'tower-executor',
      enforcement: 'tower-executor',
    })
    session.onToolEvent?.({
      tool: 'bash',
      target: line,
      status: !result.timedOut && result.exitCode === 0 ? 'completed' : 'failed',
      exitCode: result.exitCode,
      exitSource: result.exitCode === null ? 'unknown' : 'tower-executor',
      enforcement: 'tower-executor',
    })
    const status = result.timedOut ? ' (timed out)' : result.exitCode === null ? ' (did not run)' : ''
    return reply(
      `exit code ${result.exitCode ?? 'none'}${status}${result.truncated ? ', output truncated' : ''}\n${output.slice(-8000)}`,
      result.exitCode === 0,
    )
  }
}

export function createCodexDriver(options: CodexDriverOptions): CodexDriver {
  return new CodexDriver(options)
}

/**
 * The stage's sandbox is read-only on purpose, so that every edit becomes a patch the Tower approves per path.
 * Told nothing, a model seeing a read-only sandbox concludes it cannot edit and does not try (live, 31 October).
 */
export function editInstructions(edit: { default: string; allow: string[] } | undefined): string | null {
  // Codex reads files through its shell. An agent prompt that says "you cannot run shell commands" made a stage
  // conclude it had no way to read the plan or the repository (20 November), so say what the sandbox does allow.
  const reading =
    'Reading and searching files with the sandboxed shell is allowed and expected: it is the only way Codex reads the repository. The ban on shell commands in your instructions means no writing and no running tests or other programs.'
  if (!edit || (edit.default !== 'allow' && edit.allow.length === 0)) {
    return [
      'The Control Tower governs this session. The sandbox is read-only and your policy allows no file edits.',
      reading,
      'If the task needs a change, do not stage files elsewhere: report which paths you would change and that the policy denies edits.',
    ].join(' ')
  }
  const where = edit.default === 'allow' ? 'any path not denied to you' : edit.allow.join(', ')
  return [
    'The Control Tower governs this session. The sandbox is read-only on purpose: it does not mean you cannot edit.',
    reading,
    `Make file changes with apply_patch. Each patch goes to the Control Tower, which approves changes to ${where} and declines the rest.`,
    'Do not use the shell to write files. Keep changes to paths you may edit in their own patches.',
  ].join(' ')
}
