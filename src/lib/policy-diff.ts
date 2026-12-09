import { STAGES, type AgentConfig, type Binding, type PatternPolicy, type PublishedConfig } from '../types'
import type { PolicySection } from './readiness'

/** One difference between what is enforced and what is saved, in words a reviewer can approve. */
export interface PolicyChange {
  section: PolicySection
  /** What changed, e.g. "Implementer: edit rules". */
  label: string
  /** How it changed, e.g. "30 to 45" or "added tests/**". */
  detail: string
}

/** The binding's configuration in the shape the server records at publish. */
export const currentConfig = (binding: Binding): PublishedConfig => ({
  agents: binding.agents,
  pipeline: binding.pipeline,
  budgets: binding.budgets,
  reviewPolicy: binding.reviewPolicy,
  mcpAccess: binding.mcpAccess ?? [],
  ...(binding.pluginAccess?.length ? { pluginAccess: binding.pluginAccess } : {}),
  baseline: binding.baseline ?? null,
  defaultModel: binding.defaultModel,
  revokedSkills: (binding.revokedSkills ?? []).map((entry) => entry.id),
  offline: binding.offline ?? null,
  ...(binding.requiredGuarantees?.length
    ? { requiredGuarantees: [...binding.requiredGuarantees].sort() }
    : {}),
  ...(binding.commandOutputFolders?.length ? { commandOutputFolders: [...binding.commandOutputFolders] } : {}),
})

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

const shown = (value: unknown): string =>
  value === undefined || value === null || value === '' ? 'none' : String(value)

/** "added a, b; removed c", or '' when the lists hold the same items. */
function listChange(before: readonly string[] = [], after: readonly string[] = []): string {
  const added = after.filter((item) => !before.includes(item))
  const removed = before.filter((item) => !after.includes(item))
  return [
    added.length > 0 ? `added ${added.join(', ')}` : '',
    removed.length > 0 ? `removed ${removed.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('; ')
}

function patternChange(before: PatternPolicy, after: PatternPolicy): string {
  const allow = listChange(before.allow, after.allow)
  const deny = listChange(before.deny, after.deny)
  return [
    before.default !== after.default ? `default ${before.default} to ${after.default}` : '',
    allow ? `allow: ${allow}` : '',
    deny ? `deny: ${deny}` : '',
  ]
    .filter(Boolean)
    .join('. ')
}

const RULE_KINDS = [
  ['read', 'read rules'],
  ['edit', 'edit rules'],
  ['bash', 'command rules'],
  ['webfetch', 'web access'],
] as const

function agentChanges(before: AgentConfig, after: AgentConfig): PolicyChange[] {
  const changes: PolicyChange[] = []
  const add = (what: string, detail: string) =>
    changes.push({ section: 'agents', label: `${after.name}: ${what}`, detail })
  if (before.model !== after.model) {
    add('model', `${shown(before.model ?? 'default')} to ${shown(after.model ?? 'default')}`)
  }
  const skills = listChange(before.skills, after.skills)
  if (skills) add('skills', skills)
  const tools = listChange(before.mcpTools, after.mcpTools)
  if (tools) add('MCP tools', tools)
  for (const [kind, label] of RULE_KINDS) {
    const detail = patternChange(before.authority[kind], after.authority[kind])
    if (detail) add(label, detail)
  }
  if (!same(before.authority.delegation, after.authority.delegation)) add('delegation', 'changed')
  const folders = listChange(before.authority.externalDirectories, after.authority.externalDirectories)
  if (folders) add('folders outside the repository', folders)
  if (before.prompt !== after.prompt) add('instruction', 'edited')
  return changes
}

const BUDGETS: [keyof Binding['budgets'], string][] = [
  ['maxRunMinutes', 'Budget (minutes)'],
  ['maxRepairAttempts', 'Repair attempts'],
  ['maxReviewRounds', 'Review rounds'],
  ['onRoundsExhausted', 'When rounds run out'],
  ['onTestFailure', 'When tests fail'],
  ['maxRunTokens', 'Token budget per run'],
  ['maxContextChars', 'Context limit'],
]

const BASELINE = [
  ['denyRead', 'Never readable'],
  ['denyEdit', 'Never editable'],
  ['denyCommands', 'Never runnable'],
] as const

/**
 * Lists what differs between the published configuration and the binding as saved. An empty list means
 * nothing this function knows how to name changed; the config hash stays the authority on whether
 * anything did.
 */
export function diffPolicy(published: PublishedConfig, binding: Binding): PolicyChange[] {
  const now = currentConfig(binding)
  const changes: PolicyChange[] = []

  for (const [key, label] of BASELINE) {
    const detail = listChange(published.baseline?.[key], now.baseline?.[key])
    if (detail) changes.push({ section: 'access', label, detail })
  }

  for (const agent of now.agents) {
    const before = published.agents.find((entry) => entry.id === agent.id)
    if (!before) changes.push({ section: 'agents', label: agent.name, detail: 'added' })
    else changes.push(...agentChanges(before, agent))
  }
  for (const agent of published.agents) {
    if (!now.agents.some((entry) => entry.id === agent.id)) {
      changes.push({ section: 'agents', label: agent.name, detail: 'removed' })
    }
  }

  for (const stage of STAGES) {
    const before = published.pipeline.find((entry) => entry.stage === stage)
    const after = now.pipeline.find((entry) => entry.stage === stage)
    if (!before || !after) {
      if (before || after) {
        changes.push({ section: 'pipeline', label: `Stage ${stage}`, detail: after ? 'added' : 'removed' })
      }
      continue
    }
    const parts = [
      before.enabled !== after.enabled ? (after.enabled ? 'enabled' : 'disabled') : '',
      before.review !== after.review ? `human review ${before.review} to ${after.review}` : '',
      (before.autoReview !== false) !== (after.autoReview !== false)
        ? `auto review ${after.autoReview !== false ? 'on' : 'off'}`
        : '',
      before.agentId !== after.agentId ? `agent ${before.agentId} to ${after.agentId}` : '',
    ].filter(Boolean)
    if (parts.length > 0) {
      changes.push({ section: 'pipeline', label: `Stage ${stage}`, detail: parts.join(', ') })
    }
  }

  for (const [key, label] of BUDGETS) {
    if (!same(published.budgets[key], now.budgets[key])) {
      changes.push({
        section: 'pipeline',
        label,
        detail: `${shown(published.budgets[key])} to ${shown(now.budgets[key])}`,
      })
    }
  }
  if (!same(published.budgets.reviewRoundsByStage, now.budgets.reviewRoundsByStage)) {
    changes.push({ section: 'pipeline', label: 'Rework rounds per stage', detail: 'changed' })
  }
  const skipped = listChange(published.budgets.skipReviewWhenClean, now.budgets.skipReviewWhenClean)
  if (skipped) changes.push({ section: 'pipeline', label: 'Skip review when clean', detail: skipped })

  if (published.defaultModel !== now.defaultModel) {
    changes.push({
      section: 'pipeline',
      label: 'Default model',
      detail: `${shown(published.defaultModel)} to ${shown(now.defaultModel)}`,
    })
  }
  if (published.reviewPolicy.assertionChanges !== now.reviewPolicy.assertionChanges) {
    changes.push({
      section: 'pipeline',
      label: 'Review when a test assertion changes',
      detail: now.reviewPolicy.assertionChanges ? 'turned on' : 'turned off',
    })
  }
  const sensitive = listChange(published.reviewPolicy.sensitivePaths, now.reviewPolicy.sensitivePaths)
  if (sensitive) changes.push({ section: 'pipeline', label: 'Sensitive paths', detail: sensitive })

  const revoked = listChange(published.revokedSkills, now.revokedSkills)
  if (revoked) {
    changes.push({
      section: 'skills',
      label: 'Revoked skills',
      detail: revoked.replace('removed', 'restored').replace('added', 'revoked'),
    })
  }
  const servers = new Set([...published.mcpAccess, ...now.mcpAccess].map((entry) => entry.server))
  for (const server of servers) {
    const before = published.mcpAccess.find((entry) => entry.server === server)
    const after = now.mcpAccess.find((entry) => entry.server === server)
    if (!same(before, after)) {
      changes.push({
        section: 'skills',
        label: `MCP server ${server}`,
        detail: !before ? 'access granted' : !after ? 'access removed' : 'tools or stages changed',
      })
    }
  }

  const pluginIds = new Set([...(published.pluginAccess ?? []), ...(now.pluginAccess ?? [])].map((p) => p.id))
  for (const id of pluginIds) {
    const before = published.pluginAccess?.find((entry) => entry.id === id)
    const after = now.pluginAccess?.find((entry) => entry.id === id)
    if (same(before, after)) continue
    const names = (entry?: { skills: string[]; agents: string[] }) => [...(entry?.skills ?? []), ...(entry?.agents ?? [])]
    const stageNote =
      before && after && !same(before.stages, after.stages)
        ? `stages ${(before.stages ?? ['all']).join(', ')} to ${(after.stages ?? ['all']).join(', ')}`
        : ''
    const detail = [listChange(names(before), names(after)), stageNote].filter(Boolean).join('; ')
    changes.push({
      section: 'skills',
      label: `Plugin ${id}`,
      detail: !before ? `allowed${detail ? ` (${detail})` : ''}` : !after ? 'removed' : detail || 'changed',
    })
  }

  if (!same(published.offline, now.offline)) {
    changes.push({
      section: 'runtime',
      label: 'Offline behaviour',
      detail:
        published.offline?.mode !== now.offline?.mode
          ? `${shown(published.offline?.mode)} to ${shown(now.offline?.mode)}`
          : 'timings changed',
    })
  }
  const outputs = listChange(published.commandOutputFolders, now.commandOutputFolders)
  if (outputs) changes.push({ section: 'access', label: 'Test command output folders', detail: outputs })
  const guarantees = listChange(published.requiredGuarantees, now.requiredGuarantees)
  if (guarantees) changes.push({ section: 'runtime', label: 'Required guarantees', detail: guarantees })

  return changes
}

/** How many changes fall in each section, for the dots in the policy navigation. */
export function changesBySection(changes: PolicyChange[]): Partial<Record<PolicySection, number>> {
  const counts: Partial<Record<PolicySection, number>> = {}
  for (const change of changes) counts[change.section] = (counts[change.section] ?? 0) + 1
  return counts
}
