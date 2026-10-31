import { useState } from 'react'
import { useRuntimes } from '../../hooks/useRuntimes'
import { levelSummary, RUNTIME_NAMES } from '../../lib/runtimes'
import type { Repository, RuntimeId, RuntimeView } from '../../types'
import { Dialog } from './Dialog'
import { ReadinessChecks } from './ReadinessChecks'

const blocked = (view: RuntimeView) => view.readiness.some((check) => check.state === 'blocked')

/**
 * Choosing how a repository is governed. Nothing is created until the person confirms; each runtime shows
 * whether it is ready on this machine and what it backs on each launch path.
 */
export function GovernDialog({
  repository,
  onClose,
  onConfirm,
}: {
  repository: Repository
  onClose: () => void
  onConfirm: (runtime: RuntimeId) => void
}) {
  const { data, error, checking, refresh } = useRuntimes()
  const runnable = (data?.runtimes ?? []).filter((view) => view.adapter)
  const [chosen, setChosen] = useState<RuntimeId>('opencode')
  const current = runnable.find((view) => view.id === chosen)
  return (
    <Dialog title={`Govern ${repository.name}`} onClose={onClose} wide>
      <p className="hint path">{repository.path}</p>
      {error && <p className="banner error">{error}</p>}
      {!data && !error && <p className="hint">Checking which runtimes are installed…</p>}
      <fieldset className="runtime-choices">
        <legend>Which runtime will the agents run on?</legend>
        {runnable.map((view) => (
          <label key={view.id} className={view.id === chosen ? 'runtime-choice chosen' : 'runtime-choice'}>
            <input
              type="radio"
              name="runtime"
              value={view.id}
              checked={view.id === chosen}
              // The choices arrive after the dialog opens; start keyboard users on the choice, not on Cancel.
              autoFocus={view.id === chosen}
              onChange={() => setChosen(view.id as RuntimeId)}
            />
            <span className="runtime-name">{RUNTIME_NAMES[view.id]}</span>
            <span className="runtime-version">
              {view.launch?.version ? `${view.launch.version}` : 'not found'}
              {view.version?.status === 'tested'
                ? ', tested'
                : view.version
                  ? `, ${view.version.status}`
                  : ''}
            </span>
            <span className="runtime-levels">
              Tower-driven: {levelSummary(view.guarantees.tower)}. Sessions you start:{' '}
              {levelSummary(view.guarantees.manual)}.
            </span>
            <ReadinessChecks checks={view.readiness} compact />
          </label>
        ))}
      </fieldset>
      {current && blocked(current) && (
        <div className="banner warn">
          <ReadinessChecks checks={current.readiness} checking={checking} onCheckAgain={refresh} />
          <p>You can still govern it now; runs wait until these are fixed.</p>
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={!current} onClick={() => onConfirm(chosen)}>
          Govern with {RUNTIME_NAMES[chosen]}
        </button>
      </div>
    </Dialog>
  )
}
