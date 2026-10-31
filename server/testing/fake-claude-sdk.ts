import type {
  HookCallbackMatcher,
  ModelUsage,
  Options,
  PreToolUseHookInput,
  Query,
  SDKMessage,
  SDKPermissionDenial,
  SdkMcpToolDefinition,
} from '@anthropic-ai/claude-agent-sdk'
import type { ClaudeSdk } from '../runtime/claude-code/sdk.js'

/**
 * A stand-in for the Agent SDK with no binary and no model. Each prompt plays one scripted turn: tool calls go
 * through the hooks the driver registered, and calls to an SDK MCP tool run its real handler, so the driver's
 * decision and Execute paths are exercised exactly as they would be under Claude Code.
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
  /** Ends the turn with an error result carrying this message. */
  error?: string
  /** Waits for `interrupt()` before finishing. */
  hang?: boolean
}

const usageOf = (tokens: number): ModelUsage => ({
  inputTokens: tokens,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  webSearchRequests: 0,
  costUSD: tokens / 1e6,
  contextWindow: 200_000,
  maxOutputTokens: 32_000,
})

type FakeServer = { type: 'sdk'; name: string; instance: { tools: SdkMcpToolDefinition<never>[] } }

export class FakeClaudeSdk {
  readonly calls: { prompt: string; options: Options }[] = []
  readonly interrupted: number[] = []
  /** Results of every tool call the fake attempted: `allowed` or the hook's denial reason. */
  readonly outcomes: { tool: string; outcome: string }[] = []
  private readonly turns: FakeTurn[] = []

  /** Queues the next turn; with none queued a prompt replies "finished" and reports nothing. */
  next(turn: FakeTurn) {
    this.turns.push(turn)
  }

  readonly sdk: ClaudeSdk = {
    createSdkMcpServer: ((options: { name: string; tools?: SdkMcpToolDefinition<never>[] }) => ({
      type: 'sdk',
      name: options.name,
      instance: { tools: options.tools ?? [] },
    })) as unknown as ClaudeSdk['createSdkMcpServer'],
    query: ((params: { prompt: string; options?: Options }) =>
      this.play(params.prompt, params.options ?? {})) as unknown as ClaudeSdk['query'],
  }

  private play(prompt: string, options: Options): Query {
    const call = this.calls.push({ prompt, options })
    const turn = this.turns.shift() ?? {}
    const sessionId = options.sessionId ?? options.resume ?? 'fake'
    let release: () => void = () => undefined
    const interrupted = new Promise<void>((resolve) => {
      release = resolve
    })
    const self = this
    async function* run(): AsyncGenerator<SDKMessage, void> {
      yield {
        type: 'system',
        subtype: 'init',
        model: options.model ?? 'unknown',
        tools: [...((options.tools as string[]) ?? []), ...Object.keys(options.mcpServers ?? {})],
        cwd: options.cwd ?? '',
        session_id: sessionId,
      } as unknown as SDKMessage
      const denials: SDKPermissionDenial[] = []
      for (const [index, step] of (turn.calls ?? []).entries()) {
        const toolUseId = `tu_${call}_${index}`
        const reason = await self.decide(options.hooks?.PreToolUse ?? [], step, toolUseId, options.cwd ?? '')
        if (reason) {
          denials.push({ tool_name: step.tool, tool_use_id: toolUseId, tool_input: step.input })
          self.outcomes.push({ tool: step.tool, outcome: reason })
          continue
        }
        self.outcomes.push({ tool: step.tool, outcome: 'allowed' })
        const mcp = /^mcp__(.+?)__(.+)$/.exec(step.tool)
        if (mcp) {
          const server = options.mcpServers?.[mcp[1]] as unknown as FakeServer | undefined
          const definition = server?.instance.tools.find((entry) => entry.name === mcp[2])
          if (definition) await definition.handler(step.input as never, {})
        }
      }
      if (turn.hang) await interrupted
      yield {
        type: 'assistant',
        message: {
          id: `msg_${call}`,
          model: turn.model ?? options.model,
          content: [{ type: 'text', text: turn.text ?? 'finished' }],
        },
        parent_tool_use_id: null,
        session_id: sessionId,
      } as unknown as SDKMessage
      const modelUsage = Object.fromEntries(
        Object.entries(turn.usage ?? {}).map(([model, tokens]) => [model, usageOf(tokens)]),
      )
      yield {
        type: 'result',
        subtype: turn.error ? 'error_during_execution' : 'success',
        is_error: Boolean(turn.error),
        result: turn.text ?? 'finished',
        errors: turn.error ? [turn.error] : [],
        modelUsage,
        permission_denials: denials,
        session_id: sessionId,
      } as unknown as SDKMessage
    }
    const generator = run() as Query
    generator.interrupt = async () => {
      self.interrupted.push(call)
      release()
      return undefined
    }
    return generator
  }

  private async decide(
    matchers: HookCallbackMatcher[],
    step: FakeToolCall,
    toolUseId: string,
    cwd: string,
  ): Promise<string | null> {
    for (const matcher of matchers) {
      for (const hook of matcher.hooks) {
        const output = await hook(
          {
            hook_event_name: 'PreToolUse',
            session_id: 'fake',
            transcript_path: '',
            cwd,
            tool_name: step.tool,
            tool_input: step.input,
            tool_use_id: toolUseId,
            ...(step.agentType ? { agent_id: 'sub_1', agent_type: step.agentType } : {}),
          } as PreToolUseHookInput,
          toolUseId,
          { signal: new AbortController().signal },
        )
        const specific = 'hookSpecificOutput' in output ? output.hookSpecificOutput : undefined
        if (specific?.hookEventName === 'PreToolUse' && specific.permissionDecision === 'deny') {
          return specific.permissionDecisionReason ?? 'denied'
        }
      }
    }
    return null
  }
}
