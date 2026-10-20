import type { Binding } from '../src/types.js'
import { COMPILER_VERSION } from './compile.js'

export interface StaleBinding {
  bindingId: string
  repositoryName: string
  reasons: string[]
}

/** Why a published repository is running something other than what the Tower would deploy now. */
export function staleReasons(binding: Binding, orgHash: string): string[] {
  if (binding.status !== 'published' || !binding.lastDeployment) return []
  const reasons: string[] = []
  const deployment = binding.lastDeployment
  if ((deployment.compilerVersion ?? 1) < COMPILER_VERSION) reasons.push('compiled by an older Tower')
  if ((deployment.orgPolicyHash ?? '') !== orgHash) reasons.push('organisation policy changed')
  if (!deployment.verification.ok) reasons.push('last deployment did not verify')
  return reasons
}

export function findStale(bindings: Binding[], orgHash: string): StaleBinding[] {
  return bindings
    .map((binding) => ({
      bindingId: binding.id,
      repositoryName: binding.repositoryName,
      reasons: staleReasons(binding, orgHash),
    }))
    .filter((entry) => entry.reasons.length > 0)
}

export interface RolloutOutcome {
  bindingId: string
  repositoryName: string
  ok: boolean
  policyVersion?: number
  error?: string
}

/**
 * Republishes bindings one after another. One failure (an unapproved instruction, a repository that
 * moved) is reported and skipped; it never stops the rest, and nothing is published in parallel.
 */
export async function rollout(
  targets: { id: string; repositoryName: string }[],
  publish: (
    bindingId: string,
  ) => Promise<{ policyVersion: number; lastDeployment: { verification: { ok: boolean } } | null }>,
): Promise<RolloutOutcome[]> {
  const outcomes: RolloutOutcome[] = []
  for (const target of targets) {
    try {
      const published = await publish(target.id)
      const verified = published.lastDeployment?.verification.ok === true
      outcomes.push({
        bindingId: target.id,
        repositoryName: target.repositoryName,
        ok: verified,
        policyVersion: published.policyVersion,
        ...(verified ? {} : { error: 'Published, but the deployment did not verify.' }),
      })
    } catch (error) {
      outcomes.push({
        bindingId: target.id,
        repositoryName: target.repositoryName,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return outcomes
}
