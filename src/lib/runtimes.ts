import type { DescribedRuntime, GuaranteeView, Level, RuntimeView } from '../types'

export const RUNTIME_NAMES: Record<DescribedRuntime, string> = {
  opencode: 'OpenCode',
  'claude-code': 'Claude Code',
  codex: 'Codex',
}

/** Copy rule: only Verified may be called enforced; readback is never called full or guaranteed. */
export const LEVEL_LABEL: Record<Level, string> = {
  verified: 'Enforced',
  configured: 'Configured',
  proposed: 'Proposed',
  'not-available': 'Not available',
}

export const LEVEL_MEANING: Record<Level, string> = {
  verified: 'An attempted violation was refused and recorded on this version and platform.',
  configured: 'Set up, but no behavioural test has run here, so it is not called enforced.',
  proposed: 'Designed, not yet set up or tested.',
  'not-available': 'This runtime cannot do it, or a test showed it does not hold.',
}

export function levelSummary(guarantees: GuaranteeView[]): string {
  const count = (level: Level) => guarantees.filter((guarantee) => guarantee.level === level).length
  return `${count('verified')} enforced, ${count('configured')} configured`
}

/** The evidence behind a level, as one line for a tooltip or a disclosure. */
export function evidenceLine(guarantee: GuaranteeView): string {
  return [guarantee.note, guarantee.evidence ? `Evidence: ${guarantee.evidence}` : null, guarantee.capped]
    .filter(Boolean)
    .join(' ')
}

export const viewOf = (runtimes: RuntimeView[] | undefined, id: DescribedRuntime) =>
  runtimes?.find((entry) => entry.id === id) ?? null

/** Required guarantees the runtime does not back at Verified on Tower-driven runs (publish refuses these). */
export function shortfalls(view: RuntimeView | null, required: string[] | undefined): GuaranteeView[] {
  if (!view || !required?.length) return []
  return view.guarantees.tower.filter(
    (guarantee) => required.includes(guarantee.id) && guarantee.level !== 'verified',
  )
}
