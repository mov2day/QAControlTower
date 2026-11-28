import type { Binding, InstructionVersion, SkillRef } from '../src/types.js'
import { sha256 } from './hash.js'

export interface Actor {
  id: string
  label: string
}

export const SYSTEM_ACTOR: Actor = { id: 'system', label: 'system' }

const latestFor = (binding: Binding, agentId: string): InstructionVersion | undefined =>
  (binding.instructionVersions ?? []).filter((entry) => entry.agentId === agentId).at(-1)

/**
 * Brings the version history in line with the agents' current prompts. A changed prompt becomes a
 * new draft revision (or updates the author's own unapproved draft); a prompt that matches an
 * earlier approved revision is a revert and needs no new approval. Returns the agents touched.
 */
export function syncInstructionVersions(binding: Binding, actor: Actor, now = new Date()): string[] {
  const versions = (binding.instructionVersions ??= [])
  const touched: string[] = []
  for (const agent of binding.agents) {
    const hash = sha256(agent.prompt)
    const latest = latestFor(binding, agent.id)
    if (latest?.hash === hash) continue
    const at = now.toISOString()
    const automatic = actor.id === 'system'

    if (!latest) {
      versions.push({
        agentId: agent.id,
        version: 1,
        hash,
        prompt: agent.prompt,
        status: 'approved',
        createdAt: at,
        createdBy: actor.label,
        approvedBy: 'system (baseline)',
        approvedAt: at,
        publishedIn: [],
      })
    } else if (latest.status === 'draft' && latest.createdById === actor.id) {
      // The author keeps editing their own draft: one revision, not one per keystroke.
      latest.hash = hash
      latest.prompt = agent.prompt
      latest.createdAt = at
    } else {
      const earlier = versions.find(
        (entry) => entry.agentId === agent.id && entry.hash === hash && entry.status === 'approved',
      )
      versions.push({
        agentId: agent.id,
        version: latest.version + 1,
        hash,
        prompt: agent.prompt,
        status: automatic || earlier ? 'approved' : 'draft',
        createdAt: at,
        createdBy: actor.label,
        createdById: actor.id,
        ...(automatic || earlier
          ? {
              approvedBy: automatic
                ? 'system (built-in update)'
                : `${actor.label} (revert to v${earlier!.version})`,
              approvedAt: at,
            }
          : {}),
        publishedIn: [],
      })
    }
    touched.push(agent.id)
  }
  return touched
}

/** Agents whose current instruction is still an unapproved draft. */
export function unapprovedInstructions(binding: Binding): string[] {
  return binding.agents
    .filter((agent) => {
      const latest = latestFor(binding, agent.id)
      return latest !== undefined && latest.hash === sha256(agent.prompt) && latest.status === 'draft'
    })
    .map((agent) => agent.id)
}

export function approveInstruction(
  binding: Binding,
  agentId: string,
  approver: Actor,
  now = new Date(),
): InstructionVersion {
  const latest = latestFor(binding, agentId)
  if (!latest || latest.status !== 'draft')
    throw new Error('There is no unapproved instruction change for that agent.')
  if (
    binding.governance?.requireInstructionApproval &&
    latest.createdById &&
    latest.createdById === approver.id
  ) {
    throw new Error('A different person must approve this change: approval is required and you wrote it.')
  }
  latest.status = 'approved'
  latest.approvedBy = approver.label
  latest.approvedAt = now.toISOString()
  return latest
}

/** Records which revision each agent ran under for this policy version. */
export function markPublished(
  binding: Binding,
  policyVersion: number,
  /** The instructions that were actually deployed; defaults to what the binding holds now. */
  sent: { agentId: string; hash: string }[] = binding.agents.map((agent) => ({
    agentId: agent.id,
    hash: sha256(agent.prompt),
  })),
) {
  for (const { agentId, hash } of sent) {
    const agent = { id: agentId }
    const version = (binding.instructionVersions ?? []).findLast(
      (entry) => entry.agentId === agent.id && entry.hash === hash,
    )
    if (version && !version.publishedIn.includes(policyVersion)) version.publishedIn.push(policyVersion)
  }
}

/** Version history without prompt bodies, which can be large and are fetched per agent on demand. */
export const withoutPromptBodies = (binding: Binding): Binding => ({
  ...binding,
  instructionVersions: (binding.instructionVersions ?? []).map((entry) => ({ ...entry, prompt: undefined })),
})

export interface SkillDrift {
  id: string
  reason: 'changed' | 'missing'
}

/** Skills deployed under this policy whose content no longer matches what was approved at publish. */
export function skillDrift(binding: Binding, current: SkillRef[]): SkillDrift[] {
  const drift: SkillDrift[] = []
  for (const deployed of binding.lastDeployment?.skills ?? []) {
    const now = current.find((skill) => skill.id === deployed.id)
    if (!now) drift.push({ id: deployed.id, reason: 'missing' })
    else if (now.hash !== deployed.hash) drift.push({ id: deployed.id, reason: 'changed' })
  }
  return drift
}
