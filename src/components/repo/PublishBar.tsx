import type { PolicyChange } from '../../lib/policy-diff'
import type { PublishNeeds } from '../../lib/readiness'
import type { Binding } from '../../types'

interface Props {
  binding: Binding
  needs: PublishNeeds
  /** Named changes, or null when they cannot be listed. */
  changes: PolicyChange[] | null
  busy: string | null
  /** Offered only when there is a published configuration to go back to. */
  onDiscard?: () => void
  onReview: () => void
}

/**
 * Stays at the foot of the repository page while what is saved is not what is enforced, so the way to
 * publish is always in the same place and never mistaken for done.
 */
export function PublishBar({ binding, needs, changes, busy, onDiscard, onReview }: Props) {
  const count = changes?.length ?? 0
  const headline = needs.first
    ? 'Not enforced yet'
    : needs.unpublished
      ? count > 0
        ? `${count} unpublished ${count === 1 ? 'change' : 'changes'}`
        : 'Unpublished changes'
      : 'Needs publishing again'
  const detail = needs.first
    ? 'Nothing here governs agents until you publish.'
    : [
        needs.unpublished ? `Saved, but agents still run under v${binding.policyVersion}.` : '',
        ...needs.reasons,
      ]
        .filter(Boolean)
        .join(' ')
  return (
    <section className={`publish-bar${needs.first ? ' first' : ''}`} aria-label="Publishing">
      <p className="publish-bar-text" role="status">
        <strong>{headline}</strong> <span>{detail}</span>
      </p>
      <div className="publish-bar-actions">
        {onDiscard && needs.unpublished && (
          <button type="button" className="quiet" disabled={busy !== null} onClick={onDiscard}>
            Discard
          </button>
        )}
        <button type="button" className="primary" disabled={busy !== null} onClick={onReview}>
          {busy === 'publish' ? 'Publishing…' : needs.first ? 'Review and publish' : 'Review and publish'}
        </button>
      </div>
    </section>
  )
}
