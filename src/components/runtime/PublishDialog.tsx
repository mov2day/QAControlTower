import { useRuntimes } from '../../hooks/useRuntimes'
import { LEVEL_LABEL, RUNTIME_NAMES, shortfalls, viewOf } from '../../lib/runtimes'
import type { Binding } from '../../types'
import { Dialog } from './Dialog'
import { PUBLISHED_FILES } from './files'

/** What publishing will write and keep, and what would make the Tower refuse it, before anything is written. */
export function PublishDialog({
  binding,
  onClose,
  onConfirm,
}: {
  binding: Binding
  onClose: () => void
  onConfirm: () => void
}) {
  const runtime = binding.runtime ?? 'opencode'
  const { data } = useRuntimes()
  const view = viewOf(data?.runtimes, runtime)
  const missing = shortfalls(view, binding.requiredGuarantees)
  const blockers = (view?.readiness ?? []).filter((check) => check.state === 'blocked')
  const refused =
    missing.length > 0 || blockers.some((check) => check.id === 'installed' || check.id === 'version')
  return (
    <Dialog title={`Publish to ${binding.repositoryName}`} onClose={onClose} wide>
      <p>
        Writes the {RUNTIME_NAMES[runtime]} configuration into <code>{binding.repositoryPath}</code>, then
        checks what {RUNTIME_NAMES[runtime]} makes of it.
      </p>
      <h3>Files</h3>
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
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary" onClick={onConfirm}>
          {refused ? 'Publish anyway' : 'Publish and enforce'}
        </button>
      </div>
    </Dialog>
  )
}
