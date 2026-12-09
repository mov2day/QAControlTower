import type { Binding, OrgPolicy } from '../src/types.js'
// @ts-expect-error — plain JS asset deployed verbatim into governed repositories.
import { evaluateToolCall, matchCommand } from './assets/control-tower/core.js'
import { compilePluginPolicy } from './policy.js'
import { compileConfig, type PermissionValue } from './runtime/opencode-compile.js'
import { narrowForDeploy } from './org-policy.js'

export interface ProbeRequest {
  agentId: string
  tool: string
  /** The path, command, URL, skill name or agent the tool would act on. */
  target: string
}

export type ProbeLayer = 'organisation' | 'binding' | 'opencode' | 'plugin' | 'allowed'

export interface ProbeResult {
  allowed: boolean
  /** The first layer that refuses, or "allowed". */
  layer: ProbeLayer
  ruleId: string
  detail: string
  target: string
  /** Set when the agent is not part of the pipeline, so the plugin would apply its read-only floor. */
  note?: string
}

const OPENCODE_KEY: Record<string, string> = {
  edit: 'edit',
  write: 'edit',
  patch: 'edit',
  multiedit: 'edit',
  apply_patch: 'edit',
  read: 'read',
  bash: 'bash',
  webfetch: 'webfetch',
  websearch: 'websearch',
  skill: 'skill',
  task: 'task',
  glob: 'glob',
  grep: 'grep',
  list: 'list',
}

/** Last matching rule wins, as OpenCode resolves a compiled permission map. */
export function resolvePermission(value: PermissionValue | undefined, subject: string): 'allow' | 'deny' {
  if (value === undefined) return 'deny'
  if (typeof value === 'string') return value === 'allow' ? 'allow' : 'deny'
  let decision: 'allow' | 'deny' = 'deny'
  for (const [pattern, action] of Object.entries(value)) {
    if (matchCommand(pattern, subject)) decision = action === 'allow' ? 'allow' : 'deny'
  }
  return decision
}

function argsFor(tool: string, target: string): Record<string, string> {
  if (OPENCODE_KEY[tool] === 'edit' || tool === 'read') return { filePath: target }
  if (tool === 'bash') return { command: target }
  if (tool === 'webfetch') return { url: target }
  if (tool === 'websearch') return { query: target }
  if (tool === 'skill') return { name: target }
  if (tool === 'task') return { subagent_type: target }
  return {}
}

export interface ProbeContext {
  binding: Binding
  org: OrgPolicy | null | undefined
  emergencyDeny: { reason: string } | null | undefined
  towerUrl: string
}

/**
 * Dry-runs one tool call against the policy as currently configured, using the plugin's own
 * decision function, so the answer is what enforcement would say. It never touches a repository.
 */
export function probePolicy(
  { binding, org, emergencyDeny, towerUrl }: ProbeContext,
  request: ProbeRequest,
): ProbeResult {
  const base = { target: request.target }
  if (emergencyDeny) {
    return {
      ...base,
      allowed: false,
      layer: 'organisation',
      ruleId: 'ORG-DENY',
      detail: `Emergency deny in force: ${emergencyDeny.reason}`,
    }
  }
  if (binding.status === 'revoked') {
    return {
      ...base,
      allowed: false,
      layer: 'binding',
      ruleId: 'POLICY-REVOKED',
      detail: 'This binding has been revoked.',
    }
  }
  if (!binding.agents.some((agent) => agent.id === request.agentId)) throw new Error('Unknown agent.')

  const effective = narrowForDeploy(binding, org)
  const policy = compilePluginPolicy(effective, towerUrl)
  const configured = policy.agents[request.agentId]
  const rules = configured ?? policy.floor
  const note = configured
    ? undefined
    : 'This agent is not part of the pipeline, so the read-only floor applies.'

  // OpenCode refuses first, before the plugin's hook runs.
  const key = OPENCODE_KEY[request.tool] ?? request.tool
  const permission = (
    compileConfig(effective).agent[request.agentId] as
      { permission?: Record<string, PermissionValue> } | undefined
  )?.permission
  const plugin = evaluateToolCall(
    policy,
    rules,
    binding.repositoryPath,
    request.tool,
    argsFor(request.tool, request.target),
  ) as {
    allowed: boolean
    ruleId: string
    detail: string
    target: string
  }
  const opencode = configured
    ? resolvePermission(permission?.[key] ?? permission?.['*'], plugin.target || request.target)
    : 'allow'
  if (opencode === 'deny') {
    return {
      ...base,
      note,
      allowed: false,
      layer: 'opencode',
      ruleId: `OPENCODE-${key.toUpperCase()}`,
      detail: `OpenCode's compiled permission for "${key}" denies this before the plugin runs.`,
    }
  }
  if (!plugin.allowed) {
    return {
      ...base,
      note,
      allowed: false,
      layer: 'plugin',
      ruleId: plugin.ruleId,
      detail: plugin.detail,
      target: plugin.target,
    }
  }
  return {
    ...base,
    note,
    allowed: true,
    layer: 'allowed',
    ruleId: plugin.ruleId,
    detail: plugin.detail,
    target: plugin.target,
  }
}
