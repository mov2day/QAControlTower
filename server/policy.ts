import { createHmac, timingSafeEqual } from 'node:crypto'
import type { AgentRole, Binding, OfflineConfig, PatternPolicy, PluginAccess, Stage } from '../src/types.js'
import { DEFAULT_OFFLINE } from '../src/types.js'
import { asksWhenExhausted, REVIEW_RUBRIC, roundsFor } from './auto-review.js'
import { canonicalJson } from './hash.js'
import { HARD_DENY_READ, ORCHESTRATOR_ID, REVIEWER_ID, SETUP_ID } from './catalog.js'
import { mcpReaderAgent, mcpReaderId, mcpToolKey } from './mcp.js'

/** Bump whenever compiled output changes meaning, so older deployments are forced to republish. */
export const COMPILER_VERSION = 15

const grantedAccess = (binding: Binding) =>
  (binding.mcpAccess ?? []).filter((entry) => entry.tools.length > 0)

/** MCP tool ids a reader is granted; the only non-built-in permission keys the Tower emits. */
export const mcpToolKeys = (binding: Binding): Set<string> =>
  new Set(
    grantedAccess(binding).flatMap((entry) => entry.tools.map((tool) => mcpToolKey(entry.server, tool.name))),
  )

export const mcpWriteToolKeys = (binding: Binding): string[] =>
  grantedAccess(binding).flatMap((entry) =>
    entry.tools.filter((tool) => tool.write).map((tool) => mcpToolKey(entry.server, tool.name)),
  )

/** The binding as compiled: one reader per granted MCP server, reachable only from its granted stages. */
/** Whether a plugin may be used by an agent: any working agent unless the plugin was limited to named stages. */
export function pluginAppliesTo(binding: Binding, plugin: PluginAccess, agentId: string): boolean {
  if (!plugin.stages) return true
  return binding.pipeline.some(
    (gate) => gate.enabled && gate.agentId === agentId && plugin.stages!.includes(gate.stage),
  )
}

/**
 * Allowed plugins are loaded whole into Claude Code runs, so every working agent (or each stage the plugin was limited to) may call their skills and, where
 * it may delegate at all, their agents. A plugin's own agents are not configured here, so the policy's floor
 * (read-only) governs what they may do. Skills are carried apart from `skills` so none is preloaded.
 */
function withPluginAccess(binding: Binding, agents: Binding['agents']): Binding['agents'] {
  const runsPlugins = binding.runtime === 'claude-code' || binding.runtime === 'codex'
  const allPlugins = runsPlugins ? (binding.pluginAccess ?? []) : []
  if (allPlugins.length === 0) return agents
  return agents.map((agent) => {
    if (agent.role === 'web-reader' || agent.role === 'mcp-reader') return agent
    const plugins = allPlugins.filter((plugin) => pluginAppliesTo(binding, plugin, agent.id))
    if (plugins.length === 0) return agent
    const skills = plugins.flatMap((plugin) => plugin.skills)
    // Only Claude Code delegates to a plugin's own agents by name.
    const pluginAgents = binding.runtime === 'claude-code' ? plugins.flatMap((plugin) => plugin.agents) : []
    const delegation = agent.authority.delegation
    return {
      ...agent,
      pluginSkills: skills,
      authority: delegation.enabled && pluginAgents.length > 0
        ? {
            ...agent.authority,
            delegation: {
              ...delegation,
              allowedAgents: [...new Set([...delegation.allowedAgents, ...pluginAgents])],
            },
          }
        : agent.authority,
    }
  })
}

export function effectiveBinding(binding: Binding): Binding {
  const stageTargets = [
    ...binding.pipeline.filter((gate) => gate.enabled).map((gate) => gate.agentId),
    ...(autoReviewed(binding).length > 0 ? [REVIEWER_ID] : []),
    ...(binding.agents.some((agent) => agent.id === SETUP_ID) ? [SETUP_ID] : []),
  ]
  // Reader roles and their tool lists are derived at publish time from repository
  // grants. Older or imported agent records must not carry those grants forward.
  const readerIds = new Set([
    ...grantedAccess(binding).map((entry) => mcpReaderId(entry.server)),
    ...binding.agents.filter((agent) => agent.role === 'mcp-reader').map((agent) => agent.id),
  ])
  const withOrchestrator = binding.agents
    .filter((agent) => agent.role !== 'mcp-reader')
    .map(({ mcpTools: _tools, pluginSkills: _skills, ...agent }) => {
      const delegation = agent.authority.delegation
      const allowedAgents = agent.id === ORCHESTRATOR_ID ? stageTargets : delegation.allowedAgents
      return {
        ...agent,
        authority: {
          ...agent.authority,
          delegation: {
            ...delegation,
            enabled: agent.id === ORCHESTRATOR_ID || delegation.enabled,
            allowedAgents: allowedAgents.filter((id) => !readerIds.has(id)),
          },
        },
      }
    })
  const withPlugins = withPluginAccess(binding, withOrchestrator)
  const access = grantedAccess(binding)
  if (access.length === 0) return { ...binding, agents: withPlugins }
  const readers = access.map(mcpReaderAgent)
  const agents = withPlugins
    .filter((agent) => !readers.some((reader) => reader.id === agent.id))
    .map((agent) => {
      const extra = access
        .filter((entry) => agent.stage !== null && entry.stages.includes(agent.stage))
        .map((entry) => mcpReaderId(entry.server))
      if (extra.length === 0) return agent
      const delegation = agent.authority.delegation
      const allowedAgents = [...new Set([...(delegation.enabled ? delegation.allowedAgents : []), ...extra])]
      return {
        ...agent,
        authority: { ...agent.authority, delegation: { ...delegation, enabled: true, allowedAgents } },
      }
    })
  return { ...binding, agents: [...agents, ...readers] }
}

const autoReviewed = (binding: Binding) =>
  binding.pipeline.filter((gate) => gate.enabled && gate.autoReview !== false)

/** Pipeline agents, the system agents the pipeline needs, and every agent they may delegate to. */
export function activeAgentIds(binding: Binding): Set<string> {
  const ids = new Set(binding.pipeline.filter((gate) => gate.enabled).map((gate) => gate.agentId))
  if (autoReviewed(binding).length > 0) ids.add(REVIEWER_ID)
  if (binding.agents.some((agent) => agent.id === ORCHESTRATOR_ID)) ids.add(ORCHESTRATOR_ID)
  const queue = [...ids]
  while (queue.length > 0) {
    const id = queue.shift()
    const agent = binding.agents.find((entry) => entry.id === id)
    if (!agent?.authority.delegation.enabled) continue
    for (const child of agent.authority.delegation.allowedAgents) {
      if (ids.has(child) || !binding.agents.some((entry) => entry.id === child)) continue
      ids.add(child)
      queue.push(child)
    }
  }
  return ids
}

/** The reviewer must not grade its own model's work. */
export function validateReviewSetup(binding: Binding): string[] {
  if (!binding.pipeline.some((gate) => gate.enabled)) return ['No stages enabled in the pipeline.']
  const gates = autoReviewed(binding)
  if (gates.length === 0) return []
  const reviewer = binding.agents.find((agent) => agent.id === REVIEWER_ID)
  if (!reviewer) return ['Automated review is enabled but the binding has no Reviewer agent.']
  if (!reviewer.model) {
    return ['Choose a model for the Reviewer agent; it must differ from the models whose work it reviews.']
  }
  const problems: string[] = []
  for (const gate of gates) {
    const agent = binding.agents.find((entry) => entry.id === gate.agentId)
    const model = agent?.model ?? binding.defaultModel
    if (model === reviewer.model) {
      problems.push(
        `The Reviewer uses ${model}, the same model as the ${gate.stage} stage it reviews. Pick a different reviewer model.`,
      )
    }
  }
  return problems
}

export const revokedSkillIds = (binding: Pick<Binding, 'revokedSkills'>): string[] =>
  (binding.revokedSkills ?? []).map((entry) => entry.id)

export function pipelineNote(binding: Binding): string {
  const lines = binding.pipeline
    .filter((gate) => gate.enabled)
    .map((gate, index) => {
      const checks = [
        gate.autoReview !== false ? `then the ${REVIEWER_ID} subagent` : null,
        gate.review === 'blocking' ? `then human approval (/approve ${gate.stage})` : null,
      ].filter(Boolean)
      return `${index + 1}. ${gate.stage}: delegate to ${gate.agentId}${checks.length ? `, ${checks.join(', ')}` : ''}`
    })
  return `\n\nThis repository's pipeline, in order (up to ${binding.budgets.maxReviewRounds ?? 2} rework rounds per stage; run only the stages the request needs):\n${lines.join('\n')}`
}

export interface ManualPipeline {
  orchestratorId: string
  reviewerId: string
  /** Agents outside the pipeline the orchestrator may delegate to once a person types `/approve <id>`. */
  helpers: string[]
  maxReviewRounds: number
  gates: Array<{
    stage: Stage
    agentId: string
    autoReview: boolean
    humanGate: boolean
    /** Rework rounds for this stage. */
    maxRounds: number
    /** Whether a stage out of rounds (or going nowhere) stops for a person. */
    asksWhenExhausted: boolean
  }>
  rubrics: Record<string, string>
}

function compileManualPipeline(binding: Binding): ManualPipeline {
  return {
    orchestratorId: ORCHESTRATOR_ID,
    reviewerId: REVIEWER_ID,
    helpers: binding.agents.some((agent) => agent.id === SETUP_ID) ? [SETUP_ID] : [],
    maxReviewRounds: binding.budgets.maxReviewRounds ?? 2,
    gates: binding.pipeline
      .filter((gate) => gate.enabled)
      .map((gate) => ({
        stage: gate.stage,
        agentId: gate.agentId,
        autoReview: gate.autoReview !== false,
        humanGate: gate.review === 'blocking',
        maxRounds: roundsFor(binding.budgets, gate.stage),
        asksWhenExhausted: asksWhenExhausted(binding.budgets, gate.review === 'blocking'),
      })),
    rubrics: REVIEW_RUBRIC,
  }
}

/** Policy document read by the in-repo Control Tower plugin at every tool call. */
export interface PolicyBundle {
  issuedAt: string
  /** Null for restrictive states (revoked, org deny), which must never lapse into allowing. */
  expiresAt: string | null
  graceUntil: string | null
  mode: OfflineConfig['mode']
  signature: string
}

export interface PluginPolicy {
  bindingId: string
  policyVersion: number
  compilerVersion: number
  revoked: boolean
  revokedSkills: string[]
  repositoryPath: string
  towerUrl: string
  agents: Record<string, PluginAgentRules>
  /** MCP tool ids whose use forces human review of the stage. */
  mcpWriteTools: string[]
  /** Stage order and gates the plugin enforces on the orchestrator in manual sessions. */
  pipeline: ManualPipeline
  /** Applied to any agent the Tower did not configure, e.g. `build` in a manual session. */
  floor: PluginAgentRules
  /** Folders (relative to the repository) a sandboxed test command may write to; absent means the whole checkout. */
  commandOutputFolders?: string[]
  /** Set while an organisation-wide emergency deny is in force; the plugin denies every tool. */
  orgDeny?: { reason: string; at: string } | null
  /** Signature and validity window, added by `signPolicy`. */
  bundle?: PolicyBundle
}

export interface PluginAgentRules {
  role?: AgentRole
  mcpTools?: string[]
  read: PatternPolicy
  edit: PatternPolicy
  bash: PatternPolicy
  webfetch: PatternPolicy
  skills: string[]
  delegation: { enabled: boolean; allowedAgents: string[] }
  externalDirectories: string[]
}

export const FLOOR: PluginAgentRules = {
  read: { default: 'allow', allow: [], deny: HARD_DENY_READ },
  edit: { default: 'deny', allow: [], deny: [] },
  bash: { default: 'deny', allow: [], deny: [] },
  webfetch: { default: 'deny', allow: [], deny: [] },
  skills: [],
  delegation: { enabled: false, allowedAgents: [] },
  externalDirectories: [],
}

export function compilePluginPolicy(source: Binding, towerUrl: string): PluginPolicy {
  const binding = effectiveBinding(source)
  const activeIds = activeAgentIds(binding)
  const revoked = revokedSkillIds(binding)
  const agents: PluginPolicy['agents'] = {}
  for (const agent of binding.agents) {
    if (!activeIds.has(agent.id)) continue
    agents[agent.id] = {
      role: agent.role ?? 'stage',
      mcpTools: agent.mcpTools ?? [],
      read: agent.authority.read,
      edit: agent.authority.edit,
      bash: agent.authority.bash,
      webfetch: agent.authority.webfetch,
      skills: [...agent.skills.filter((id) => !revoked.includes(id)), ...(agent.pluginSkills ?? [])],
      delegation: {
        enabled: agent.authority.delegation.enabled,
        allowedAgents: agent.authority.delegation.allowedAgents,
      },
      externalDirectories: agent.authority.externalDirectories,
    }
  }
  return {
    bindingId: binding.id,
    policyVersion: binding.policyVersion,
    compilerVersion: COMPILER_VERSION,
    revoked: binding.status === 'revoked',
    revokedSkills: revoked,
    repositoryPath: binding.repositoryPath,
    towerUrl,
    agents,
    mcpWriteTools: mcpWriteToolKeys(binding),
    pipeline: compileManualPipeline(binding),
    floor: structuredClone(FLOOR),
    ...(binding.commandOutputFolders?.length ? { commandOutputFolders: [...binding.commandOutputFolders] } : {}),
  }
}

/**
 * Signs a policy so the in-repo plugin can tell a Tower-issued document from an edited or stale
 * one. The signature covers every field, including the validity window.
 */
export function signPolicy(
  policy: PluginPolicy,
  secret: string,
  offline: OfflineConfig = DEFAULT_OFFLINE,
  now = new Date(),
): PluginPolicy {
  const { bundle: _previous, ...unsigned } = policy
  const restrictive = unsigned.revoked || Boolean(unsigned.orgDeny)
  const minutes = (value: number) => new Date(now.getTime() + value * 60_000).toISOString()
  const meta = {
    issuedAt: now.toISOString(),
    expiresAt: restrictive ? null : minutes(offline.ttlMinutes),
    graceUntil:
      restrictive || offline.mode !== 'grace' ? null : minutes(offline.ttlMinutes + offline.graceMinutes),
    mode: offline.mode,
  }
  const signature = createHmac('sha256', secret)
    .update(canonicalJson({ ...unsigned, bundle: meta }))
    .digest('hex')
  return { ...unsigned, bundle: { ...meta, signature } }
}

export const offlineOf = (binding: Binding): OfflineConfig => ({ ...DEFAULT_OFFLINE, ...binding.offline })

/** Server-side twin of the plugin's check, ignoring expiry: is this file exactly what the Tower signed? */
export function verifyPolicySignature(policy: PluginPolicy, secret: string): boolean {
  const { bundle, ...rest } = policy
  if (!bundle || typeof bundle.signature !== 'string') return false
  const { signature, ...meta } = bundle
  const expected = createHmac('sha256', secret)
    .update(canonicalJson({ ...rest, bundle: meta }))
    .digest('hex')
  return (
    signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
  )
}

export type PolicyFileStatus =
  | {
      state: 'valid' | 'grace' | 'expired' | 'tampered' | 'unsigned'
      issuedAt?: string
      expiresAt?: string | null
    }
  | { state: 'missing' }

/** How the plugin in a repository would currently treat its policy file. */
export function policyFileStatus(
  policy: PluginPolicy | null,
  secret: string,
  now = Date.now(),
): PolicyFileStatus {
  if (!policy) return { state: 'missing' }
  const bundle = policy.bundle
  if (!bundle) return { state: 'unsigned' }
  const info = { issuedAt: bundle.issuedAt, expiresAt: bundle.expiresAt }
  if (!verifyPolicySignature(policy, secret)) return { state: 'tampered', ...info }
  if (policy.revoked || policy.orgDeny || bundle.expiresAt === null) return { state: 'valid', ...info }
  if (now <= Date.parse(bundle.expiresAt)) return { state: 'valid', ...info }
  if (bundle.mode === 'grace' && bundle.graceUntil && now <= Date.parse(bundle.graceUntil))
    return { state: 'grace', ...info }
  return { state: 'expired', ...info }
}
