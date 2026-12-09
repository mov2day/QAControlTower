import { DEFAULT_RUNTIME, type Binding, type LaunchContext } from '../../src/types.js'
import type { AuditInput } from '../audit.js'
import { versionCheck } from './versions.js'

/** Audit publish-time observations without claiming that they describe the person's Codex home. */
export function runtimePublishAudit(
  binding: Binding,
  currentReadback: LaunchContext | undefined,
  towerLaunch: LaunchContext | null,
  actor: string,
  policyVersion: number,
): AuditInput[] {
  const base = { actor, bindingId: binding.id, runId: null, stage: null, policyVersion, ruleId: null }
  const events: AuditInput[] = []
  const runtime = binding.runtime ?? DEFAULT_RUNTIME
  const version = versionCheck(runtime, towerLaunch?.version ?? null)
  if (version.action === 'refuse' && version.message) {
    events.push({
      ...base,
      kind: 'runtime-version',
      title: `Runtime version blocks Tower-driven runs for ${binding.repositoryName}`,
      detail: `${version.message} The publish-time verification failed; the files may already have been written.`,
    })
  }
  const before = binding.lastDeployment?.verification.launch
  if (
    runtime === 'codex' &&
    currentReadback?.launchPath === 'manual' &&
    (currentReadback.trust === 'trusted' || currentReadback.trust === 'untrusted') &&
    before?.launchPath === 'manual' &&
    (before.trust === 'trusted' || before.trust === 'untrusted') &&
    Boolean(before.configHome) &&
    before.configHome === currentReadback.configHome &&
    before.trust !== currentReadback.trust
  ) {
    events.push({
      ...base,
      kind: 'trust-change',
      title: `Codex project trust changed for ${binding.repositoryName}`,
      detail: `Publish-time readback in the Tower's Codex home changed from ${before.trust} to ${currentReadback.trust}. Personal Codex sessions may use a different home.`,
    })
  }
  return events
}
