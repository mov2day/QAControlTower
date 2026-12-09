import { useRuntimes } from '../../hooks/useRuntimes'
import { LEVEL_LABEL, RUNTIME_NAMES, shortfalls, viewOf } from '../../lib/runtimes'
import type { PolicyChange } from '../../lib/policy-diff'
import type { Binding } from '../../types'
import { Dialog } from './Dialog'
import { PUBLISHED_FILES } from './files'

/** Whether the Tower would refuse this publish, and what stands in the way. */
export function usePublishPlan(binding: Binding) {
  const runtime = binding.runtime ?? 'opencode'
  const { data } = useRuntimes()
  const view = viewOf(data?.runtimes, runtime)
  const missing = shortfalls(view, binding.requiredGuarantees)
  const blockers = (view?.readiness ?? []).filter((check) => check.state === 'blocked')
  const refused =
    missing.length > 0 || blockers.some((check) => check.id === 'installed' || check.id === 'version')
  return { runtime, missing, blockers, refused }
}

/** The files a publish writes and anything that would stop it; shared by the dialog and guided setup. */
export function PublishPlan({ plan }: { plan: ReturnType<typeof usePublishPlan> }) {
  const { runtime, missing, blockers, refused } = plan
  return (
    <>
      <h3>Files written</h3>
      <ul className="planned-files">
        {PUBLISHED_FILES[runtime].map((file) => (
          <li key={file.path}>
            <code>{file.path}</code>{' '}
            <span className={file.kind === 'merged' ? 'badge warn' : 'badge'}>
              {file.kind === 'merged' ? 'merged' : 'written'}
            </span>{' '}
            {file.note}
          </li>
        ))}
      </ul>
      <p className="hint">
        A file the Tower did not write is never replaced: publishing stops and names it instead.
      </p>
      {missing.length > 0 && (
        <div className="banner error" role="alert">
          <p>
            The Tower will refuse this publish. The binding requires guarantees {RUNTIME_NAMES[runtime]} does
            not enforce here:
          </p>
          <ul>
            {missing.map((guarantee) => (
              <li key={guarantee.id}>
                {guarantee.id} {guarantee.title}: {LEVEL_LABEL[guarantee.level].toLowerCase()}
                {guarantee.capped ? ` (${guarantee.capped})` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
      {blockers.length > 0 && (
        <div className="banner warn">
          <p>
            {refused && missing.length === 0
              ? 'The Tower will refuse this publish:'
              : 'Runs will wait until these are fixed:'}
          </p>
          <ul>
            {blockers.map((check) => (
              <li key={check.id}>
                {check.detail} {check.command && <code className="command">{check.command}</code>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}

/** A readable list of what differs from the published policy. */
export function ChangeList({ changes }: { changes: PolicyChange[] }) {
  return (
    <ul className="change-list">
      {changes.map((change, index) => (
        <li key={`${change.label}-${index}`}>
          <b>{change.label}</b>
          <span>{change.detail}</span>
        </li>
      ))}
    </ul>
  )
}

/** What publishing changes, writes and keeps, and what would make the Tower refuse it, before anything is written. */
export function PublishDialog({
  binding,
  changes,
  reasons = [],
  unexplained = false,
  onClose,
  onConfirm,
}: {
  binding: Binding
  /** What differs from the enforced policy; null when that is not known (first publish, older deployment). */
  changes?: PolicyChange[] | null
  /** Why a republish is needed apart from edits. */
  reasons?: string[]
  /** The configuration hash differs from the published one, whether or not the list above can say why. */
  unexplained?: boolean
  onClose: () => void
  onConfirm: () => void
}) {
  const plan = usePublishPlan(binding)
  const first = binding.status !== 'published'
  return (
    <Dialog title={`Publish to ${binding.repositoryName}`} onClose={onClose} wide>
      <p>
        Writes the {RUNTIME_NAMES[plan.runtime]} configuration into <code>{binding.repositoryPath}</code>,
        then checks what {RUNTIME_NAMES[plan.runtime]} makes of it.
        {!first &&
          ` This becomes policy v${binding.policyVersion + 1}; a run in progress stops at its next stage boundary.`}
      </p>
      {!first && (
        <>
          <h3>What changes from v{binding.policyVersion}</h3>
          {changes && changes.length > 0 ? (
            <ChangeList changes={changes} />
          ) : (
            <p className="hint">
              {changes && unexplained
                ? 'Something changed that this list cannot name. Review the saved configuration before publishing.'
                : changes
                ? reasons.length > 0
                  ? 'No edits of yours. The same configuration is written again.'
                  : 'Nothing was edited. The same configuration is written again.'
                : 'This version was published before the Tower kept a copy to compare with, so the edits cannot be listed. They will be from the next publish on.'}
            </p>
          )}
          {reasons.length > 0 && (
            <ul className="reason-list">
              {reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
        </>
      )}
      <PublishPlan plan={plan} />
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary" onClick={onConfirm}>
          {plan.refused ? 'Publish anyway' : 'Publish and enforce'}
        </button>
      </div>
    </Dialog>
  )
}
