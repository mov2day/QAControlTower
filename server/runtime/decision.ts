// @ts-expect-error — plain JS asset deployed verbatim into governed repositories.
import { BUILT_IN_TOOLS, evaluateToolCall } from '../assets/control-tower/core.js'
import type { PluginPolicy } from '../policy.js'
import type { ExecResult, SandboxedExecutor, StageSandbox } from './executor.js'

/**
 * The plugin's decision for one tool call, callable in process by a driver (SDK callback hooks, Codex
 * approval requests). It is the same function the OpenCode plugin and the policy dry run use, so the three
 * cannot disagree. Drivers translate their runtime's tool names into this neutral vocabulary.
 */
export type NeutralTool = 'read' | 'edit' | 'shell' | 'fetch' | 'search' | 'delegate' | 'skill' | 'mcp'

export interface NeutralCall {
  tool: NeutralTool
  /** Path, command line, URL, query, agent id, skill name, or MCP tool id. */
  target: string
}

export interface Decision {
  allowed: boolean
  ruleId: string
  detail: string
  target: string
}

const CORE_TOOL: Record<Exclude<NeutralTool, 'mcp'>, string> = {
  read: 'read',
  edit: 'edit',
  shell: 'bash',
  fetch: 'webfetch',
  search: 'websearch',
  delegate: 'task',
  skill: 'skill',
}

function coreArguments(call: NeutralCall): Record<string, string> {
  switch (call.tool) {
    case 'read':
    case 'edit':
      return { filePath: call.target }
    case 'shell':
      return { command: call.target }
    case 'fetch':
      return { url: call.target }
    case 'search':
      return { query: call.target }
    case 'delegate':
      return { subagent_type: call.target }
    case 'skill':
      return { name: call.target }
    case 'mcp':
      return {}
  }
}

/**
 * May this agent make this call? An agent the policy does not name is refused outright: a driver only runs
 * agents the Tower configured, so an unknown one is a mistake, not a case for the manual-session floor.
 */
export function decideToolCall(
  policy: PluginPolicy,
  agentId: string,
  root: string,
  call: NeutralCall,
): Decision {
  const refuse = (ruleId: string, detail: string): Decision => ({
    allowed: false,
    ruleId,
    detail,
    target: call.target,
  })
  if (policy.orgDeny) return refuse('ORG-DENY', `Emergency deny in force: ${policy.orgDeny.reason}`)
  if (policy.revoked) return refuse('POLICY-REVOKED', 'This binding has been revoked.')
  const rules = policy.agents[agentId]
  if (!rules) return refuse('AGENT-NOT-IN-POLICY', `Agent "${agentId}" is not part of this policy.`)
  if (call.tool === 'mcp' && (BUILT_IN_TOOLS as Set<string>).has(call.target)) {
    return refuse('MCP-NAME-RESERVED', `"${call.target}" is a built-in tool name, not an MCP tool.`)
  }
  const tool = call.tool === 'mcp' ? call.target : CORE_TOOL[call.tool]
  const result = evaluateToolCall(policy, rules, root, tool, coreArguments(call)) as Decision
  return { allowed: result.allowed, ruleId: result.ruleId, detail: result.detail, target: result.target }
}

export interface AllowlistedCommand {
  policy: PluginPolicy
  agentId: string
  root: string
  executor: SandboxedExecutor
  argv: string[]
  sandbox: StageSandbox
  env: Record<string, string>
  timeoutMs: number
  outputCap: number
}

/**
 * Execute's command path: the allowlist decides first, then the command runs under the stage sandbox. Neither
 * replaces the other. A refused command is never started.
 */
export async function runAllowlistedCommand(
  request: AllowlistedCommand,
): Promise<{ decision: Decision; result: ExecResult | null }> {
  const commandLine = request.argv.join(' ')
  const decision = decideToolCall(request.policy, request.agentId, request.root, {
    tool: 'shell',
    target: commandLine,
  })
  if (!decision.allowed) return { decision, result: null }
  const result = await request.executor.run({
    argv: request.argv,
    cwd: request.root,
    env: request.env,
    sandbox: request.sandbox,
    timeoutMs: request.timeoutMs,
    outputCap: request.outputCap,
  })
  return { decision, result }
}
