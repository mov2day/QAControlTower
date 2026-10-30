import type { DescribedRuntime } from '../../src/types.js'

/**
 * Which runtime versions the Tower was tested against, and what happens on any other. Runtimes change their
 * formats between minor versions (Codex refused a setting its own protocol still lists, adapters-scoping.md
 * §14.5), so a new adapter refuses what it was not tested on. OpenCode only warns: refusing would stop every
 * existing installation that upgraded since the Tower was last verified.
 */

export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

export interface VersionPolicy {
  tested: string[]
  /** Older than this is known not to work. */
  minimum?: string
  onUntested: 'warn' | 'refuse'
}

export const TESTED_VERSIONS: Record<DescribedRuntime, VersionPolicy> = {
  opencode: { tested: ['1.18.23'], onUntested: 'warn' },
  'claude-code': { tested: ['2.1.310'], minimum: '2.1.310', onUntested: 'refuse' },
  codex: { tested: ['0.165.0'], onUntested: 'refuse' },
}

export interface VersionCheck {
  status: 'tested' | 'untested' | 'below-minimum' | 'unknown'
  action: 'none' | 'warn' | 'refuse'
  message: string | null
}

const NAMES: Record<DescribedRuntime, string> = {
  opencode: 'OpenCode',
  'claude-code': 'Claude Code',
  codex: 'Codex',
}

export function versionCheck(runtime: DescribedRuntime, installed: string | null): VersionCheck {
  const policy = TESTED_VERSIONS[runtime]
  const name = NAMES[runtime]
  const tested = policy.tested.join(', ')
  if (!installed) {
    return {
      status: 'unknown',
      action: policy.onUntested,
      message: `${name}'s version could not be read, so it cannot be matched to the tested version (${tested}).`,
    }
  }
  if (policy.minimum && compareVersions(installed, policy.minimum) < 0) {
    return {
      status: 'below-minimum',
      action: 'refuse',
      message: `${name} ${installed} is older than ${policy.minimum}, the oldest version the Tower works with.`,
    }
  }
  if (policy.tested.includes(installed)) return { status: 'tested', action: 'none', message: null }
  return {
    status: 'untested',
    action: policy.onUntested,
    message:
      policy.onUntested === 'refuse'
        ? `${name} ${installed} has not been tested with this Tower (tested: ${tested}). Install a tested version or upgrade the Tower.`
        : `${name} ${installed} has not been tested with this Tower (tested: ${tested}); guarantees verified on ${tested} read as configured until it is.`,
  }
}
