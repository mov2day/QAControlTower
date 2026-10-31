import type { Binding, PolicyFileStatus } from '../types'
import { RUNTIME_NAMES } from './runtimes'

export type LampState = 'ok' | 'attention' | 'blocked' | 'idle'
export type PageTab = 'overview' | 'agents' | 'gates' | 'skills' | 'runtime' | 'checks'

export interface Lamp {
  id: 'enforcement' | 'verification' | 'signature' | 'organisation' | 'skills' | 'instructions' | 'config'
  state: LampState
  label: string
}

export interface NextStep {
  text: string
  /** The tab where the person can act on it, when it is not the overview. */
  tab: PageTab | null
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
  const unpublished =
    published &&
    Boolean(deployment?.configHash) &&
    Boolean(binding.currentConfigHash) &&
    deployment?.configHash !== binding.currentConfigHash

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
      return { text: 'An emergency deny is in force. Nothing runs until an admin lifts it.', tab: null }
    if (revoked)
      return {
        text: 'This repository is revoked. Request reinstatement below; a different admin approves it.',
        tab: null,
      }
    if (!published || !deployment) {
      return { text: 'Not enforced yet. Review the agents and gates, then publish.', tab: null }
    }
    if (!deployment.verification.ok) {
      return {
        text: 'OpenCode did not resolve the policy as intended. Read the problems under Checks, fix them and publish again.',
        tab: 'checks',
      }
    }
    if (policy && ['expired', 'tampered', 'unsigned'].includes(policy.state)) {
      return {
        text: 'The policy in the repository cannot be trusted, so every tool is refused there. Publish again to replace it.',
        tab: null,
      }
    }
    if (pending.length > 0 && binding.governance?.requireInstructionApproval) {
      return {
        text: 'An instruction change needs a second person to approve it before it can be published.',
        tab: 'agents',
      }
    }
    if (compilerStale)
      return { text: 'Published by an older Tower. Publish again to apply current protections.', tab: null }
    if (orgStale)
      return {
        text: 'The organisation policy changed. Publish again to apply it; runs are blocked until then.',
        tab: null,
      }
    if (skillDrift.length > 0) {
      return {
        text: 'A skill changed since you published. Review it, then publish again; runs are blocked until then.',
        tab: 'skills',
      }
    }
    if (unpublished)
      return { text: 'You have changes that are not enforced yet. Publish to apply them.', tab: null }
    return { text: 'Ready. Describe a task to start a run.', tab: null }
  })()

  return { lamps, next }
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
