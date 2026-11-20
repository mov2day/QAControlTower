import type { Binding, PolicyFileStatus } from '../types'
import { RUNTIME_NAMES } from './runtimes'

export type LampState = 'ok' | 'attention' | 'blocked' | 'idle'
/** Where policy is edited: one section per concern, in the order a person sets them up. */
export type PolicySection = 'summary' | 'access' | 'agents' | 'pipeline' | 'skills' | 'runtime' | 'checks'
export type ActivityView = 'runs' | 'triggers' | 'tests'

export const POLICY_SECTIONS: { id: PolicySection; label: string; about: string }[] = [
  { id: 'summary', label: 'Summary', about: 'What is enforced, and what needs you' },
  { id: 'access', label: 'Access for every agent', about: 'What nothing here may read, change or run' },
  { id: 'agents', label: 'Agents', about: 'Model, skills, rules and instruction of each agent' },
  { id: 'pipeline', label: 'Pipeline and review', about: 'Stages, gates, budgets and review triggers' },
  { id: 'skills', label: 'Skills and tools', about: 'Mounted skills, revocations and MCP servers' },
  { id: 'runtime', label: 'Runtime', about: 'Guarantees, offline behaviour and repository memory' },
  { id: 'checks', label: 'Checks', about: 'What the runtime resolved, and a dry run' },
]

export const ACTIVITY_VIEWS: { id: ActivityView; label: string }[] = [
  { id: 'runs', label: 'Runs' },
  { id: 'triggers', label: 'Triggers' },
  { id: 'tests', label: 'Test history' },
]

export const isPolicySection = (value: string | undefined): value is PolicySection =>
  POLICY_SECTIONS.some((entry) => entry.id === value)

export const isActivityView = (value: string | undefined): value is ActivityView =>
  ACTIVITY_VIEWS.some((entry) => entry.id === value)

/** Paths of a repository's pages, so links are spelled in one place. */
export const repoPath = {
  activity: (bindingId: string, view: ActivityView = 'runs') =>
    view === 'runs' ? `/bindings/${bindingId}` : `/bindings/${bindingId}/activity/${view}`,
  policy: (bindingId: string, section: PolicySection = 'summary') =>
    section === 'summary' ? `/bindings/${bindingId}/policy` : `/bindings/${bindingId}/policy/${section}`,
  setup: (bindingId: string) => `/bindings/${bindingId}/setup`,
}

/** Links from before the page was split used `?tab=`; they still land in the right place. */
export function legacyTabPath(bindingId: string, tab: string | null): string | null {
  switch (tab) {
    case 'overview':
      return repoPath.activity(bindingId)
    case 'triggers':
    case 'tests':
      return repoPath.activity(bindingId, tab)
    case 'gates':
      return repoPath.policy(bindingId, 'pipeline')
    case 'agents':
    case 'skills':
    case 'runtime':
    case 'checks':
      return repoPath.policy(bindingId, tab)
    default:
      return null
  }
}

export interface Lamp {
  id: 'enforcement' | 'verification' | 'signature' | 'organisation' | 'skills' | 'instructions' | 'config'
  state: LampState
  label: string
}

export interface NextStep {
  text: string
  /** The policy section where the person can act on it, when there is one. */
  section: PolicySection | null
}

export interface ReadinessInput {
  binding: Binding
  policy: PolicyFileStatus | null
  /** Skills deployed under this policy whose content has since changed or gone. */
  skillDrift: string[]
  orgStale: boolean
  compilerStale: boolean
  emergency: boolean
  now?: number
}

/** "in 3 h", "in 40 min", "now": how long until a signed policy lapses. */
export function untilExpiry(expiresAt: string, now = Date.now()): string {
  const minutes = Math.round((Date.parse(expiresAt) - now) / 60_000)
  if (!Number.isFinite(minutes) || minutes <= 0) return 'now'
  if (minutes < 90) return `in ${minutes} min`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `in ${hours} h` : `in ${Math.round(hours / 24)} days`
}

/** True when a published repository has saved edits that are not enforced yet. */
export const hasUnpublishedChanges = (binding: Binding): boolean =>
  binding.status === 'published' &&
  Boolean(binding.lastDeployment?.configHash) &&
  Boolean(binding.currentConfigHash) &&
  binding.lastDeployment?.configHash !== binding.currentConfigHash

export interface RepoStatus {
  tone: 'ok' | 'attention' | 'blocked' | 'idle'
  label: string
}

/**
 * The one status vocabulary for a repository, used by its header, the repositories page and the sidebar.
 * `attention` is whatever the caller knows beyond the binding itself (a failed check, an expired signature).
 */
export function repoStatus(
  binding: Binding,
  options: { emergency?: boolean; attention?: boolean } = {},
): RepoStatus {
  if (options.emergency) return { tone: 'blocked', label: 'Emergency deny' }
  if (binding.status === 'revoked') return { tone: 'blocked', label: 'Revoked' }
  if (binding.status !== 'published') return { tone: 'idle', label: 'Not enforced' }
  if (binding.lastDeployment && !binding.lastDeployment.verification.ok)
    return { tone: 'attention', label: `v${binding.policyVersion}, check failed` }
  if (options.attention)
    return { tone: 'attention', label: `Enforced v${binding.policyVersion}, needs attention` }
  if (hasUnpublishedChanges(binding))
    return { tone: 'attention', label: `Enforced v${binding.policyVersion}, changes pending` }
  return { tone: 'ok', label: `Enforced v${binding.policyVersion}` }
}

const pendingInstructions = (binding: Binding) => {
  const latest = new Map<string, NonNullable<Binding['instructionVersions']>[number]>()
  for (const version of binding.instructionVersions ?? []) latest.set(version.agentId, version)
  return [...latest.values()]
    .filter((version) => version.status === 'draft')
    .map((version) => version.agentId)
}

/**
 * Condenses a repository's state into a handful of lamps and the one thing to do next, so a person
 * does not have to read ten panels to learn whether it is safe to run.
 */
export function computeReadiness(input: ReadinessInput): { lamps: Lamp[]; next: NextStep } {
  const { binding, policy, skillDrift, orgStale, compilerStale, emergency } = input
  const now = input.now ?? Date.now()
  const deployment = binding.lastDeployment ?? null
  const pending = pendingInstructions(binding)
  const revoked = binding.status === 'revoked'
  const published = binding.status === 'published'
  // Edits are saved at once but enforced only when published; say so rather than let them assume.
  const unpublished = hasUnpublishedChanges(binding)

  const lamps: Lamp[] = []
  lamps.push(
    emergency
      ? { id: 'enforcement', state: 'blocked', label: 'Emergency deny in force' }
      : revoked
        ? { id: 'enforcement', state: 'blocked', label: 'Revoked' }
        : published
          ? { id: 'enforcement', state: 'ok', label: `Published as v${binding.policyVersion}` }
          : { id: 'enforcement', state: 'idle', label: 'Not enforced yet' },
  )

  if (deployment) {
    const runtime = RUNTIME_NAMES[deployment.verification.launch?.runtime ?? binding.runtime ?? 'opencode']
    // A static check is of the files the Tower wrote; only a readback is the runtime's own answer.
    const checked =
      deployment.verification.mode === 'static' ? 'Files checked (no readback)' : `Checked against ${runtime}`
    lamps.push(
      deployment.verification.ok
        ? { id: 'verification', state: 'ok', label: checked }
        : { id: 'verification', state: 'blocked', label: `${runtime} check failed` },
    )
  }

  if (policy && policy.state !== 'missing') {
    const expiry = 'expiresAt' in policy ? policy.expiresAt : undefined
    if (policy.state === 'valid') {
      lamps.push({
        id: 'signature',
        state: 'ok',
        label: expiry ? `Signed, renews ${untilExpiry(expiry, now)}` : 'Signed, does not expire',
      })
    } else if (policy.state === 'grace') {
      lamps.push({ id: 'signature', state: 'attention', label: 'Expired, in grace period' })
    } else {
      lamps.push({
        id: 'signature',
        state: 'blocked',
        label: { expired: 'Policy expired', tampered: 'Policy was edited', unsigned: 'Policy is unsigned' }[
          policy.state
        ],
      })
    }
  }

  if (deployment) {
    lamps.push(
      orgStale
        ? { id: 'organisation', state: 'attention', label: 'Organisation policy changed' }
        : { id: 'organisation', state: 'ok', label: 'Organisation policy applied' },
    )
    lamps.push(
      skillDrift.length > 0
        ? { id: 'skills', state: 'attention', label: `Skill changed: ${skillDrift.join(', ')}` }
        : { id: 'skills', state: 'ok', label: 'Skills unchanged' },
    )
  }

  if (unpublished) lamps.push({ id: 'config', state: 'attention', label: 'Unpublished changes' })

  lamps.push(
    pending.length > 0
      ? {
          id: 'instructions',
          state: 'attention',
          label: `${pending.length} instruction ${pending.length === 1 ? 'change needs' : 'changes need'} approval`,
        }
      : { id: 'instructions', state: 'ok', label: 'Instructions approved' },
  )

  const next = ((): NextStep => {
    if (emergency)
      return { text: 'An emergency deny is in force. Nothing runs until an admin lifts it.', section: null }
    if (revoked)
      return {
        text: 'This repository is revoked. Request reinstatement below; a different admin approves it.',
        section: null,
      }
    if (!published || !deployment) {
      return { text: 'Not enforced yet. Review the agents and gates, then publish.', section: null }
    }
    if (!deployment.verification.ok) {
      return {
        text: 'The runtime did not resolve the policy as intended. Read the problems under Checks, fix them and publish again.',
        section: 'checks',
      }
    }
    if (policy && ['expired', 'tampered', 'unsigned'].includes(policy.state)) {
      return {
        text: 'The policy in the repository cannot be trusted, so every tool is refused there. Publish again to replace it.',
        section: null,
      }
    }
    if (pending.length > 0 && binding.governance?.requireInstructionApproval) {
      return {
        text: 'An instruction change needs a second person to approve it before it can be published.',
        section: 'agents',
      }
    }
    if (compilerStale)
      return {
        text: 'Published by an older Tower. Publish again to apply current protections.',
        section: null,
      }
    if (orgStale)
      return {
        text: 'The organisation policy changed. Publish again to apply it; runs are blocked until then.',
        section: null,
      }
    if (skillDrift.length > 0) {
      return {
        text: 'A skill changed since you published. Review it, then publish again; runs are blocked until then.',
        section: 'skills',
      }
    }
    if (unpublished)
      return { text: 'You have changes that are not enforced yet. Publish to apply them.', section: null }
    return { text: 'Ready. Describe a task to start a run.', section: null }
  })()

  return { lamps, next }
}

export interface PublishNeeds {
  /** Never published: nothing governs agents here yet. */
  first: boolean
  /** Saved edits that are not enforced. */
  unpublished: boolean
  /** Other reasons the published policy no longer stands, each a full sentence. */
  reasons: string[]
}

/** Why this repository needs publishing now, or null when what is enforced is what is saved and still good. */
export function publishNeeds(input: ReadinessInput): PublishNeeds | null {
  const { binding, policy, skillDrift, orgStale, compilerStale, emergency } = input
  if (emergency || binding.status === 'revoked') return null
  const deployment = binding.lastDeployment ?? null
  if (binding.status !== 'published' || !deployment) return { first: true, unpublished: false, reasons: [] }
  const reasons: string[] = []
  if (!deployment.verification.ok) reasons.push('The last publish did not pass its check.')
  if (policy && ['expired', 'tampered', 'unsigned'].includes(policy.state)) {
    reasons.push('The policy file in the repository cannot be trusted.')
  }
  if (compilerStale) reasons.push('It was published by an older Tower.')
  if (orgStale) reasons.push('The organisation policy changed since.')
  if (skillDrift.length > 0) reasons.push(`A skill changed since: ${skillDrift.join(', ')}.`)
  const unpublished = hasUnpublishedChanges(binding)
  return unpublished || reasons.length > 0 ? { first: false, unpublished, reasons } : null
}

/** True when the readiness says a run may start. */
export const canStartRun = (input: ReadinessInput): boolean => {
  const { binding, emergency, compilerStale, orgStale, skillDrift } = input
  return (
    !emergency &&
    binding.status === 'published' &&
    binding.lastDeployment?.verification.ok === true &&
    !compilerStale &&
    !orgStale &&
    skillDrift.length === 0
  )
}
