import { access, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Binding, SkillRef } from '../../src/types.js'
import { TOWER_CATALOG_DIR } from '../discovery.js'
import {
  compilePluginPolicy,
  offlineOf,
  signPolicy,
  verifyPolicySignature,
  type PluginPolicy,
} from '../policy.js'
import type { RuntimeLayout } from './layout.js'

/** The signed policy and installed skills of a governed repository, for any runtime layout. */

export type RenewResult = 'renewed' | 'fresh' | 'tampered' | 'missing'

export const policyPathOf = (repositoryPath: string, layout: RuntimeLayout): string =>
  join(repositoryPath, layout.dir, layout.policyFile)

export async function readPolicyAt(path: string): Promise<PluginPolicy | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as PluginPolicy
  } catch {
    return null
  }
}

/** Flips the in-repo policy to revoked so the enforcer denies at the next tool call. */
export async function revokePolicyAt(
  path: string,
  binding: Binding,
  towerUrl: string,
  secret: string,
): Promise<void> {
  const policy = compilePluginPolicy({ ...binding, status: 'revoked' }, towerUrl)
  await writeFile(
    path,
    `${JSON.stringify(signPolicy(policy, secret, offlineOf(binding)), null, 2)}\n`,
    'utf8',
  )
}

/**
 * Re-signs the policy that is already in the repository with a new validity window, and applies the
 * organisation-wide deny flag. It never recompiles from the binding, so unpublished edits cannot reach a
 * repository by way of a renewal, and it refuses to bless an edited file.
 */
export async function renewPolicyAt(
  path: string,
  binding: Binding,
  secret: string,
  orgDeny: { reason: string; at: string } | null,
  now = new Date(),
  force = false,
): Promise<RenewResult> {
  const current = await readPolicyAt(path)
  if (!current) return 'missing'
  if (!verifyPolicySignature(current, secret)) return 'tampered'
  const offline = offlineOf(binding)
  const issued = current.bundle ? Date.parse(current.bundle.issuedAt) : 0
  const denyChanged = Boolean(current.orgDeny) !== Boolean(orgDeny)
  const stale = now.getTime() - issued > (offline.ttlMinutes * 60_000) / 2
  if (!force && !denyChanged && !stale) return 'fresh'
  const next: PluginPolicy = { ...current, orgDeny }
  if (!orgDeny) delete next.orgDeny
  await writeFile(path, `${JSON.stringify(signPolicy(next, secret, offline, now), null, 2)}\n`, 'utf8')
  return 'renewed'
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )

/** Only Tower-owned skills are copied in; globals are already on the runtime's search path. */
export async function installSkillsAt(
  repositoryPath: string,
  layout: RuntimeLayout,
  skills: SkillRef[],
): Promise<string[]> {
  const written: string[] = []
  for (const skill of skills) {
    if (skill.source !== 'tower-catalog') continue
    const target = join(repositoryPath, layout.dir, layout.skillsDir, skill.id)
    await mkdir(target, { recursive: true })
    await cp(dirname(skill.location), target, {
      recursive: true,
      filter: (path) => !path.endsWith('.tower-builtin'),
    })
    written.push(join(layout.dir, layout.skillsDir, skill.id, 'SKILL.md'))
  }
  return written
}

/** Removes copies the Tower itself installed; repo-authored skills are denied, never deleted. */
export async function unmountSkillsAt(
  repositoryPath: string,
  layout: RuntimeLayout,
  revoked: string[],
  catalogDir = TOWER_CATALOG_DIR,
): Promise<string[]> {
  const removed: string[] = []
  for (const id of revoked) {
    if (!(await exists(join(catalogDir, id, 'SKILL.md')))) continue
    const target = join(repositoryPath, layout.dir, layout.skillsDir, id)
    if (!(await exists(target))) continue
    await rm(target, { recursive: true, force: true })
    removed.push(join(layout.dir, layout.skillsDir, id))
  }
  return removed
}
