import type {
  HookCallback,
  HookJSONOutput,
  Options,
  PreToolUseHookInput,
} from '@anthropic-ai/claude-agent-sdk'
import type { PluginPolicy } from '../../policy.js'
import { decideToolCall } from '../decision.js'
import { canonicalTool, toNeutral } from './tools.js'

/**
 * SDK callback hooks that put every tool call through the shared decision core before it runs. They are
 * in-process (no hook file a repository could disable, adapters-scoping.md §11.1) and fail closed: an unknown
 * tool, an agent the policy does not name, or any exception denies the call.
 */

export interface HookDenial {
  toolUseId: string | null
  tool: string
  target: string
  ruleId: string
  detail: string
  agentId: string
}

export interface DecisionHookInput {
  policy: PluginPolicy
  root: string
  /** The stage agent: the main thread of the session. Subagent calls name their own type. */
  mainAgent: string
  onDenied(denial: HookDenial): void
}

const deny = (reason: string): HookJSONOutput => ({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: reason,
  },
})

export function preToolUse({ policy, root, mainAgent, onDenied }: DecisionHookInput): HookCallback {
  return async (input) => {
    const call = input as PreToolUseHookInput
    const agentId = call.agent_type ?? mainAgent
    const toolUseId = call.tool_use_id ?? null
    const refuse = (tool: string, target: string, ruleId: string, detail: string) => {
      onDenied({ toolUseId, tool, target, ruleId, detail, agentId })
      return deny(`Control Tower denied ${tool} on '${target}' (rule ${ruleId}): ${detail}`)
    }
    try {
      const translated = toNeutral(call.tool_name, call.tool_input)
      if (translated.kind === 'free') return {}
      if (translated.kind === 'unknown') {
        return refuse(
          call.tool_name,
          '',
          'TOOL-UNKNOWN',
          `${call.tool_name} is not a tool the Tower knows how to govern.`,
        )
      }
      const decision = decideToolCall(policy, agentId, root, translated.call)
      if (decision.allowed) return {}
      return refuse(canonicalTool(translated.call), decision.target, decision.ruleId, decision.detail)
    } catch (error) {
      return refuse(
        call.tool_name ?? 'unknown',
        '',
        'HOOK-FAILED-CLOSED',
        `The Tower could not decide this call, so it was refused: ${(error as Error).message}`,
      )
    }
  }
}

export function decisionHooks(input: DecisionHookInput): NonNullable<Options['hooks']> {
  return { PreToolUse: [{ matcher: '*', hooks: [preToolUse(input)] }] }
}
