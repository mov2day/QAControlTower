import type {
  AgentConfig,
  Baseline,
  Binding,
  OrgPolicy,
  PatternPolicy,
  PublishedConfig,
} from '../src/types.js'
// @ts-expect-error — plain JS asset deployed verbatim into governed repositories.
import { parseDestination } from './assets/control-tower/core.js'
import { canonicalJson, sha256 } from './hash.js'

export const EMPTY_ORG_POLICY: OrgPolicy = { denyRead: [], denyEdit: [], denyCommands: [], allowedHosts: [] }

const isEmpty = (org: OrgPolicy | null | undefined) =>
  !org ||
  (!org.denyRead.length && !org.denyEdit.length && !org.denyCommands.length && !org.allowedHosts.length)

/** Identity of the org policy's content; '' when there is nothing to enforce. */
export function orgPolicyHash(org: OrgPolicy | null | undefined): string {
  if (!org || isEmpty(org)) return ''
  const { denyRead, denyEdit, denyCommands, allowedHosts } = org
  return sha256(canonicalJson({ denyRead, denyEdit, denyCommands, allowedHosts })).slice(0, 16)
}

const stripPort = (host: string) => host.replace(/:\d+$/, '')

/** The host part of a URL pattern such as `https://docs.example.com/*`. */
export function hostOfPattern(pattern: string): string {
  return stripPort(/^(?:[a-z][a-z0-9+.-]*:\/\/)?([^/\s]*)/i.exec(pattern)?.[1]?.toLowerCase() ?? '')
}

/** A host passes if it equals an allowed entry, or sits under an allowed `*.domain` entry. */
export function hostAllowed(host: string, allowedHosts: string[]): boolean {
  const candidate = stripPort(host.toLowerCase())
  if (!candidate || candidate.includes('*'))
    return allowedHosts.some((entry) => entry.toLowerCase() === candidate)
  return allowedHosts.some((raw) => {
    const entry = raw.toLowerCase()
    return entry.startsWith('*.') ? candidate.endsWith(entry.slice(1)) : candidate === entry
  })
}

/** The host of an org entry, which may be a bare host, `*.domain` or a pasted URL. Null when unreadable. */
const orgHostOf = (entry: string): string | null => parseDestination(entry)?.host ?? null

/**
 * True when every host a rule could match lies inside the org's entry: an exact host inside the same host or a
 * `*.domain` above it, a `*.domain` inside an equal or wider `*.domain`, and `*` only under an org `*`.
 */
export function hostWithin(ruleHost: string, orgEntry: string): boolean {
  const org = orgHostOf(orgEntry)
  if (!org || !ruleHost) return false
  if (org === '*') return true
  if (ruleHost === '*') return false
  if (ruleHost.startsWith('*.')) return org.startsWith('*.') && (ruleHost === org || ruleHost.endsWith(org.slice(1)))
  return org.startsWith('*.') ? ruleHost.endsWith(org.slice(1)) : ruleHost === org
}

const withinOrg = (pattern: string, allowedHosts: string[]): boolean => {
  const host = parseDestination(pattern)?.host
  return Boolean(host) && allowedHosts.some((entry) => hostWithin(host!, entry))
}

const extend = (policy: PatternPolicy, patterns: string[]): PatternPolicy => ({
  ...policy,
  deny: [...policy.deny, ...patterns.filter((pattern) => !policy.deny.includes(pattern))],
})

function narrowWeb(policy: PatternPolicy, allowedHosts: string[]): PatternPolicy {
  if (allowedHosts.length === 0) return policy
  // An agent that could fetch anything is cut down to exactly the org's hosts; one with its own
  // allowlist keeps only the entries that fall inside them.
  const allow =
    policy.default === 'allow' && policy.allow.length === 0
      ? allowedHosts.flatMap((entry) => {
          const host = orgHostOf(entry)
          return host ? [`https://${host}/*`] : []
        })
      : policy.allow.filter((pattern) => withinOrg(pattern, allowedHosts))
  return { default: 'deny', allow, deny: policy.deny }
}

const narrowAgent = (agent: AgentConfig, org: OrgPolicy): AgentConfig => ({
  ...agent,
  authority: {
    ...agent.authority,
    read: extend(agent.authority.read, org.denyRead),
    edit: extend(agent.authority.edit, org.denyEdit),
    bash: extend(agent.authority.bash, org.denyCommands),
    webfetch: narrowWeb(agent.authority.webfetch, org.allowedHosts),
  },
})

/**
 * Effective authority = organisation policy ∩ repository configuration. Returns the binding as it
 * must be compiled; the stored binding is untouched, so the UI still shows what the repository chose.
 */
export function applyOrgPolicy(binding: Binding, org: OrgPolicy | null | undefined): Binding {
  if (isEmpty(org)) return binding
  return { ...binding, agents: binding.agents.map((agent) => narrowAgent(agent, org!)) }
}

const isBaselineEmpty = (baseline: Baseline | undefined) =>
  !baseline || (!baseline.denyRead.length && !baseline.denyEdit.length && !baseline.denyCommands.length)

/** Adds the repository's own never-touch rules to every agent. Deny rules only; they cannot widen anything. */
export function applyBaseline(binding: Binding): Binding {
  const baseline = binding.baseline
  if (isBaselineEmpty(baseline)) return binding
  return {
    ...binding,
    agents: binding.agents.map((agent) => ({
      ...agent,
      authority: {
        ...agent.authority,
        read: extend(agent.authority.read, baseline!.denyRead),
        edit: extend(agent.authority.edit, baseline!.denyEdit),
        bash: extend(agent.authority.bash, baseline!.denyCommands),
      },
    })),
  }
}

/** The binding as it must be compiled: its own rules, then the repository baseline, then the organisation. */
export const narrowForDeploy = (binding: Binding, org: OrgPolicy | null | undefined): Binding =>
  applyOrgPolicy(applyBaseline(binding), org)

/** Everything an agent runs under, as one value: what is hashed, kept at publish and restored on discard. */
export const configSnapshot = (binding: Binding): PublishedConfig => ({
  agents: binding.agents,
  pipeline: binding.pipeline,
  budgets: binding.budgets,
  reviewPolicy: binding.reviewPolicy,
  mcpAccess: binding.mcpAccess ?? [],
  // Only when set, so bindings from before plugins keep their hash.
  ...(binding.pluginAccess?.length ? { pluginAccess: binding.pluginAccess } : {}),
  baseline: binding.baseline ?? null,
  defaultModel: binding.defaultModel,
  revokedSkills: (binding.revokedSkills ?? []).map((entry) => entry.id),
  offline: binding.offline ?? null,
  // Only when set, so bindings from before required guarantees keep their hash.
  ...(binding.requiredGuarantees?.length
    ? { requiredGuarantees: [...binding.requiredGuarantees].sort() }
    : {}),
  // Only when set, so bindings from before output folders keep their hash.
  ...(binding.commandOutputFolders?.length ? { commandOutputFolders: [...binding.commandOutputFolders] } : {}),
})

/** Identity of everything an agent runs under, so unpublished edits can be told from what is enforced. */
export const configHash = (binding: Binding): string =>
  sha256(canonicalJson(configSnapshot(binding))).slice(0, 16)

/**
 * Puts a binding's editable configuration back to what was published. Skill revocations are their own
 * audited action and stay as they are, so a skill revoked since then is dropped from the restored agents.
 */
export function restorePublishedConfig(binding: Binding, config: PublishedConfig): void {
  const revoked = new Set((binding.revokedSkills ?? []).map((entry) => entry.id))
  const copy = structuredClone(config)
  binding.agents = copy.agents.map((agent) => ({
    ...agent,
    skills: agent.skills.filter((id) => !revoked.has(id)),
  }))
  binding.pipeline = copy.pipeline
  binding.budgets = copy.budgets
  binding.reviewPolicy = copy.reviewPolicy
  binding.mcpAccess = copy.mcpAccess
  binding.pluginAccess = copy.pluginAccess?.length ? copy.pluginAccess : undefined
  binding.baseline = copy.baseline ?? undefined
  binding.defaultModel = copy.defaultModel
  binding.offline = copy.offline ?? undefined
  binding.requiredGuarantees = copy.requiredGuarantees?.length ? copy.requiredGuarantees : undefined
  binding.commandOutputFolders = copy.commandOutputFolders?.length ? copy.commandOutputFolders : undefined
}

/**
 * The binding as a run must see it: the configuration that was published, with the live parts (revocation,
 * revoked skills) left as they are. Saved but unpublished edits never reach a run through this.
 */
export function publishedBinding(binding: Binding): Binding {
  const config = binding.lastDeployment?.config
  if (!config) return binding
  const copy = structuredClone(binding)
  restorePublishedConfig(copy, config)
  return copy
}
