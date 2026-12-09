import { useEffect, useState } from 'react'
import { Navigate, NavLink, useNavigate, useParams, useSearchParams } from 'react-router'
import { api } from '../api'
import { usePublishedConfig } from '../hooks/usePublishedConfig'
import type { Tower } from '../hooks/useTower'
import { diffPolicy } from '../lib/policy-diff'
import {
  canStartRun,
  computeReadiness,
  isActivityView,
  isPolicySection,
  legacyTabPath,
  publishNeeds,
  repoPath,
  repoStatus,
} from '../lib/readiness'
import type { Binding, PolicyFileStatus, ProviderModel, Role, Run, SkillRef } from '../types'
import { ActivityView } from './repo/ActivityView'
import { PolicyView } from './repo/PolicyView'
import { PublishBar } from './repo/PublishBar'
import { SetupFlow } from './repo/SetupFlow'
import { ChangeList, PublishDialog } from './runtime/PublishDialog'
import { ConfirmDialog } from './ui/ConfirmDialog'

interface Props {
  binding: Binding
  runs: Run[]
  compilerVersion?: number
  orgPolicyHash?: string
  emergency?: boolean
  role: Role
  tower: Tower
}

type Asking = 'publish' | 'discard' | 'revoke' | null

/**
 * One governed repository. Activity is what happens in it; Policy is what agents may do there. Edits to
 * policy save at once and are enforced on publish, which the bar at the foot of the page keeps in view.
 */
export function BindingPage({
  binding,
  runs,
  compilerVersion,
  orgPolicyHash,
  emergency = false,
  role,
  tower,
}: Props) {
  const { guard, busy } = tower
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [first, second] = (useParams()['*'] ?? '').split('/').filter(Boolean)
  const [skills, setSkills] = useState<SkillRef[]>([])
  const [models, setModels] = useState<ProviderModel[]>([])
  const [asking, setAsking] = useState<Asking>(null)
  const [focusTask, setFocusTask] = useState(0)

  useEffect(() => {
    void api
      .skills(binding.repositoryPath)
      .then(setSkills)
      .catch(() => setSkills([]))
    void api
      .models(binding.repositoryPath, binding.runtime ?? 'opencode')
      .then(setModels)
      .catch(() => setModels([]))
  }, [binding.repositoryPath, binding.runtime])

  const [policy, setPolicy] = useState<PolicyFileStatus | null>(null)
  useEffect(() => {
    if (binding.status === 'draft' && !binding.lastDeployment) return
    let live = true
    const load = () =>
      api
        .policyStatus(binding.id)
        .then((next) => live && setPolicy(next))
        .catch(() => live && setPolicy(null))
    void load()
    const timer = setInterval(load, 15_000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [binding.id, binding.status, binding.policyVersion, binding.lastDeployment])

  const published = usePublishedConfig(binding)

  const deployment = binding.lastDeployment ?? null
  const compilerStale = deployment !== null && (deployment.compilerVersion ?? 1) < (compilerVersion ?? 1)
  // Skill folders are executable guidance: a changed one stops runs until someone republishes.
  const skillDrift =
    skills.length === 0
      ? []
      : (deployment?.skills ?? [])
          .filter((deployed) => {
            const current = skills.find((skill) => skill.id === deployed.id)
            return !current || current.hash !== deployed.hash
          })
          .map((deployed) => deployed.id)
  // A deployment made under a different organisation policy no longer reflects it.
  const orgStale = deployment !== null && (deployment.orgPolicyHash ?? '') !== (orgPolicyHash ?? '')
  const readinessInput = { binding, policy, skillDrift, orgStale, compilerStale, emergency }
  const { lamps, next } = computeReadiness(readinessInput)
  const canRun = canStartRun(readinessInput)
  const needs = publishNeeds(readinessInput)
  const status = repoStatus(binding, {
    emergency,
    attention: lamps.some(
      (lamp) => lamp.id !== 'config' && (lamp.state === 'attention' || lamp.state === 'blocked'),
    ),
  })
  // Null until the published configuration is known; the hash, not this list, says whether anything changed.
  const changes = published && binding.status === 'published' ? diffPolicy(published, binding) : null

  const legacy = first ? null : legacyTabPath(binding.id, params.get('tab'))
  if (legacy) return <Navigate to={legacy} replace />

  if (first === 'setup') {
    if (binding.status !== 'draft' || deployment) return <Navigate to={repoPath.policy(binding.id)} replace />
    return <SetupFlow binding={binding} tower={tower} />
  }

  const area = first === 'policy' ? 'policy' : 'activity'
  const section = isPolicySection(second) ? second : 'summary'
  const view = first === 'activity' && isActivityView(second) ? second : 'runs'
  const pending = needs && !needs.first ? (changes?.length ?? 0) || (needs.unpublished ? 1 : 0) : 0

  return (
    <div className="repo-page">
      <header className="binding-header">
        <div className="binding-title">
          <div className="title-row">
            <h2>{binding.repositoryName}</h2>
            <span className={`status-pill ${status.tone}`}>
              <span className="dot" aria-hidden="true" />
              {status.label}
            </span>
          </div>
          <p className="meta path" title={binding.repositoryPath}>
            {binding.repositoryPath}
          </p>
        </div>
        <div className="header-actions">
          {canRun && (
            <button
              type="button"
              className={needs ? '' : 'primary'}
              onClick={() => {
                navigate(repoPath.activity(binding.id))
                setFocusTask((count) => count + 1)
              }}
            >
              Start a run
            </button>
          )}
          {binding.status === 'published' && (
            <details className="more-menu">
              <summary aria-label={`More actions for ${binding.repositoryName}`}>More</summary>
              <div className="more-menu-items">
                {!needs && (
                  <button type="button" disabled={busy !== null} onClick={() => setAsking('publish')}>
                    Publish again
                  </button>
                )}
                <button
                  type="button"
                  className="danger quiet"
                  disabled={busy !== null}
                  onClick={() => setAsking('revoke')}
                >
                  Revoke policy
                </button>
              </div>
            </details>
          )}
        </div>
      </header>

      <nav className="area-switch" aria-label="Repository">
        <NavLink to={repoPath.activity(binding.id)} className={area === 'activity' ? 'active' : ''} end>
          Activity
        </NavLink>
        <NavLink to={repoPath.policy(binding.id)} className={area === 'policy' ? 'active' : ''}>
          Policy
          {pending > 0 && (
            <span className="change-count" title="Unpublished changes">
              {changes?.length || '•'}
              <span className="sr-only"> unpublished</span>
            </span>
          )}
        </NavLink>
      </nav>

      {area === 'activity' ? (
        <ActivityView
          binding={binding}
          runs={runs}
          view={view}
          canRun={canRun}
          next={next}
          role={role}
          tower={tower}
          focusTask={focusTask}
        />
      ) : (
        <PolicyView
          binding={binding}
          section={section}
          skills={skills}
          models={models}
          policy={policy}
          lamps={lamps}
          next={next}
          changes={changes}
          orgPolicyHash={orgPolicyHash}
          tower={tower}
        />
      )}

      {needs && (area === 'policy' || !needs.first) && (
        <PublishBar
          binding={binding}
          needs={needs}
          changes={changes}
          busy={busy}
          onDiscard={published ? () => setAsking('discard') : undefined}
          onReview={() => setAsking('publish')}
        />
      )}

      {asking === 'publish' && (
        <PublishDialog
          binding={binding}
          changes={changes}
          reasons={needs?.reasons}
          unexplained={Boolean(needs?.unpublished)}
          onClose={() => setAsking(null)}
          onConfirm={() => {
            setAsking(null)
            void guard('publish', () => api.publish(binding.id))
          }}
        />
      )}
      {asking === 'discard' && (
        <ConfirmDialog
          title="Discard unpublished changes?"
          confirmLabel="Discard changes"
          danger
          onClose={() => setAsking(null)}
          onConfirm={() => {
            setAsking(null)
            void guard('discard', () => api.discardDraft(binding.id))
          }}
        >
          <p>
            The configuration goes back to policy v{binding.policyVersion} as it is enforced now. This cannot
            be undone.
          </p>
          {changes && changes.length > 0 && <ChangeList changes={changes} />}
        </ConfirmDialog>
      )}
      {asking === 'revoke' && (
        <ConfirmDialog
          title={`Revoke policy for ${binding.repositoryName}?`}
          confirmLabel="Revoke policy"
          danger
          reason={{ label: 'Reason', minLength: 8, placeholder: 'Why agents must stop here' }}
          onClose={() => setAsking(null)}
          onConfirm={(reason) => {
            setAsking(null)
            void guard('revoke', () => api.revoke(binding.id, reason))
          }}
        >
          <p>
            Every agent is refused every tool in this repository and running work is cancelled. Bringing it
            back needs a request and a different admin to approve it.
          </p>
        </ConfirmDialog>
      )}
    </div>
  )
}
