import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, useNavigate } from 'react-router'
import { api } from '../../api'
import type { Tower } from '../../hooks/useTower'
import { ACTIVITY_VIEWS, repoPath, type ActivityView as View, type NextStep } from '../../lib/readiness'
import { isActiveRun, type Binding, type Role, type Run, type RunScope, type Stage } from '../../types'
import { ReinstatementPanel } from '../ReinstatementPanel'
import { RunTimeline } from '../RunTimeline'
import { TestHistoryPanel } from '../TestHistoryPanel'
import { TriggersPanel } from '../TriggersPanel'

interface Props {
  binding: Binding
  runs: Run[]
  view: View
  canRun: boolean
  next: NextStep
  role: Role
  tower: Tower
  /** Bumped by "Start a run" in the header to put the cursor in the task field. */
  focusTask: number
}

/** What happens in a repository: its runs, what starts them, and how its tests have behaved. */
export function ActivityView({ binding, runs, view, canRun, next, role, tower, focusTask }: Props) {
  const { guard, busy } = tower
  const navigate = useNavigate()
  const [task, setTask] = useState('')
  const taskInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (focusTask > 0) taskInput.current?.focus()
  }, [focusTask])
  const [preview, setPreview] = useState<{ policyVersion: number; scope: RunScope } | null>(null)
  useEffect(() => {
    const text = task.trim()
    if (text.length < 8 || binding.status !== 'published') {
      setPreview(null)
      return
    }
    let live = true
    const timer = setTimeout(() => {
      api
        .scopePreview(binding.id, text)
        .then((found) => live && setPreview(found))
        .catch(() => live && setPreview(null))
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [task, binding.id, binding.status, binding.policyVersion])
  const activeRun = runs.find(isActiveRun)
  const neverPublished = binding.status === 'draft' && !binding.lastDeployment

  return (
    <>
      <nav className="page-tabs" aria-label="Activity">
        {ACTIVITY_VIEWS.map((entry) => (
          <NavLink
            key={entry.id}
            to={repoPath.activity(binding.id, entry.id)}
            end
            className={entry.id === view ? 'active' : ''}
            aria-current={entry.id === view ? 'page' : undefined}
          >
            {entry.label}
          </NavLink>
        ))}
      </nav>

      {view === 'runs' && (
        <div className="stack">
          {binding.status === 'revoked' && <ReinstatementPanel binding={binding} role={role} tower={tower} />}
          {binding.revocation && (
            <div className="banner warn">
              Revoked {new Date(binding.revocation.at).toLocaleString()}: {binding.revocation.reason}
            </div>
          )}

          {neverPublished ? (
            <section className="panel get-started">
              <h3>This repository has no policy yet</h3>
              <p>
                Agents cannot run here until a policy is published. Setup takes three steps: pick a profile,
                set three values, review.
              </p>
              <div className="row">
                <Link className="button-link primary" to={repoPath.setup(binding.id)}>
                  Set up policy
                </Link>
                <Link to={repoPath.policy(binding.id)}>Customise everything instead</Link>
              </div>
            </section>
          ) : (
            <section className="panel">
              <h3>Run a task</h3>
              {!canRun && (
                <p className="notice">
                  {next.text}{' '}
                  {binding.status !== 'revoked' && (
                    <Link to={repoPath.policy(binding.id, next.section ?? 'summary')}>Open policy</Link>
                  )}
                </p>
              )}
              <div className="row">
                <input
                  ref={taskInput}
                  aria-label="Task for the pipeline"
                  value={task}
                  placeholder="Describe the task for the pipeline"
                  onChange={(event) => setTask(event.target.value)}
                />
                <button
                  type="button"
                  className="primary"
                  disabled={!canRun || task.trim().length < 8 || busy !== null || Boolean(preview?.scope.blocked)}
                  onClick={() =>
                    guard('run', async () => {
                      await api.startRun(binding.id, task.trim(), activeRun !== undefined)
                      setTask('')
                      if (activeRun) navigate(repoPath.activity(binding.id, 'triggers'))
                    })
                  }
                >
                  {activeRun ? 'Queue run' : 'Start run'}
                </button>
              </div>
              {preview && (
                <p className={preview.scope.blocked ? 'notice' : 'hint'} aria-live="polite">
                  {preview.scope.blocked ?? (
                    <>
                      Will run {preview.scope.stages.join(', then ')} under policy v{preview.policyVersion}
                      {preview.scope.skipped.length > 0 && `, skipping ${preview.scope.skipped.join(', ')}`}.{' '}
                      {preview.scope.reason}
                    </>
                  )}
                </p>
              )}
              {activeRun && canRun && (
                <p className="hint">
                  {activeRun.id} is still {activeRun.status.replace(/_/g, ' ')} here. One run at a time works
                  in a repository, so a new one waits its turn.
                </p>
              )}
            </section>
          )}

          {runs.length === 0
            ? !neverPublished && (
                <p className="empty">
                  No runs yet. Runs appear here with their stages, evidence and review gates.
                </p>
              )
            : runs.map((run) => (
                <RunTimeline
                  key={run.id}
                  run={run}
                  onReview={(stage: Stage, decision, note) =>
                    guard('review', () => api.review(run.id, stage, decision, note))
                  }
                  onCancel={() => guard('cancel', () => api.cancelRun(run.id))}
                />
              ))}
        </div>
      )}
      {view === 'triggers' && <TriggersPanel binding={binding} role={role} />}
      {view === 'tests' && <TestHistoryPanel bindingId={binding.id} />}
    </>
  )
}
