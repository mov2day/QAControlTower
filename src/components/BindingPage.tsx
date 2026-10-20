import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { api } from '../api'
import { canStartRun, computeReadiness, type PageTab } from '../lib/readiness'
import type { Tower } from '../hooks/useTower'
import type { Binding, PolicyFileStatus, ProviderModel, Role, Run, SkillRef, Stage } from '../types'
import { BaselinePanel } from './BaselinePanel'
import { InstructionHistory } from './InstructionHistory'
import { OfflinePanel } from './OfflinePanel'
import { ReinstatementPanel } from './ReinstatementPanel'
import { TemplatePanel } from './TemplatePanel'
import { ProbePanel } from './ProbePanel'
import { PipelinePanel } from './PipelinePanel'
import { ReviewPolicyPanel } from './ReviewPolicyPanel'
import { SkillGovernancePanel } from './SkillGovernancePanel'
import { AgentEditor } from './AgentEditor'
import { EffectivePermissions } from './EffectivePermissions'
import { McpAccessPanel } from './McpAccessPanel'
import { RunTimeline } from './RunTimeline'
import { StatusStrip } from './StatusStrip'

interface Props {
  binding: Binding
  runs: Run[]
  compilerVersion?: number
  orgPolicyHash?: string
  emergency?: boolean
  role: Role
  tower: Tower
}

const TABS: { id: PageTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'agents', label: 'Agents' },
  { id: 'gates', label: 'Gates & budgets' },
  { id: 'skills', label: 'Skills & tools' },
  { id: 'checks', label: 'Checks' },
]

/** One governed repository: pipeline, authority, skills, publishing, revocation and its runs. */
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
  const [skills, setSkills] = useState<SkillRef[]>([])
  const [models, setModels] = useState<ProviderModel[]>([])
  const [agentId, setAgentId] = useState<string>('research')
  const [task, setTask] = useState('')

  useEffect(() => {
    void api
      .skills(binding.repositoryPath)
      .then(setSkills)
      .catch(() => setSkills([]))
    void api
      .models(binding.repositoryPath)
      .then(setModels)
      .catch(() => setModels([]))
  }, [binding.repositoryPath])

  const patch = (changes: Partial<Binding>) => tower.patchBinding(binding.id, changes)

  const [params, setParams] = useSearchParams()
  const requested = params.get('tab')
  const tab: PageTab = TABS.some((entry) => entry.id === requested) ? (requested as PageTab) : 'overview'
  const goTo = (next: PageTab) => setParams(next === 'overview' ? {} : { tab: next }, { replace: true })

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
  const stale = compilerStale
  const reviewPolicy = binding.reviewPolicy ?? { assertionChanges: true, sensitivePaths: [] }
  const revokedSkills = binding.revokedSkills ?? []

  const agentsTab = (
    <>
      <TemplatePanel binding={binding} tower={tower} />

      <section className="panel">
        <h3>Agents</h3>
        <nav className="tabs">
          {binding.agents.map((agent) => (
            <button
              type="button"
              key={agent.id}
              className={agent.id === agentId ? 'active' : ''}
              onClick={() => setAgentId(agent.id)}
            >
              {agent.name}
            </button>
          ))}
        </nav>
        {binding.agents
          .filter((agent) => agent.id === agentId)
          .map((agent) => (
            <AgentEditor
              key={agent.id}
              bindingId={binding.id}
              agent={agent}
              peers={binding.agents}
              layerKey={`${orgPolicyHash ?? ''}|${JSON.stringify(binding.baseline ?? null)}`}
              skills={skills}
              revokedSkills={revokedSkills.map((entry) => entry.id)}
              models={models}
              onChange={(next) =>
                patch({
                  agents: binding.agents.map((entry) => (entry.id === next.id ? next : entry)),
                })
              }
            />
          ))}
        <InstructionHistory binding={binding} agentId={agentId} guard={guard} />
        <label className="inline">
          <input
            type="checkbox"
            aria-label="Require approval of instruction changes"
            checked={binding.governance?.requireInstructionApproval ?? false}
            onChange={(event) => patch({ governance: { requireInstructionApproval: event.target.checked } })}
          />
          Require a second person to approve instruction changes before publishing
        </label>
      </section>
    </>
  )

  const overviewTab = (
    <>
      {binding.status === 'revoked' && <ReinstatementPanel binding={binding} role={role} tower={tower} />}

      {binding.revocation && (
        <div className="banner warn">
          Revoked {new Date(binding.revocation.at).toLocaleString()}: {binding.revocation.reason}
        </div>
      )}

      <section className="panel actions">
        <button
          type="button"
          className="primary"
          disabled={busy !== null || binding.status === 'revoked'}
          onClick={() => guard('publish', () => api.publish(binding.id))}
        >
          {busy === 'publish' ? 'Publishing…' : 'Publish and enforce'}
        </button>
        <button
          type="button"
          className="danger"
          disabled={busy !== null || binding.status !== 'published'}
          onClick={() => {
            const reason = window.prompt('Reason for revocation (8+ characters):')
            if (reason && reason.trim().length >= 8) {
              void guard('revoke', () => api.revoke(binding.id, reason.trim()))
            }
          }}
        >
          Revoke
        </button>
      </section>

      <section className="panel">
        <h3>Run a task</h3>
        {!canRun && !stale && !emergency && (
          <p className="hint">Publish the binding and pass verification before starting a run.</p>
        )}
        <div className="row">
          <input
            value={task}
            placeholder="Describe the task for the pipeline"
            onChange={(event) => setTask(event.target.value)}
          />
          <button
            type="button"
            className="primary"
            disabled={!canRun || task.trim().length < 8 || busy !== null}
            onClick={() =>
              guard('run', async () => {
                await api.startRun(binding.id, task.trim())
                setTask('')
              })
            }
          >
            Start run
          </button>
        </div>
      </section>

      {runs.length === 0 ? (
        <p className="empty">No runs yet. Runs appear here with their stages, evidence and review gates.</p>
      ) : (
        runs.map((run) => (
          <RunTimeline
            key={run.id}
            run={run}
            onReview={(stage: Stage, decision, note) =>
              guard('review', () => api.review(run.id, stage, decision, note))
            }
            onCancel={() => guard('cancel', () => api.cancelRun(run.id))}
          />
        ))
      )}
    </>
  )

  return (
    <>
      <header className="binding-header">
        <div>
          <h2>{binding.repositoryName}</h2>
          <p className="meta">{binding.repositoryPath}</p>
        </div>
      </header>

      <StatusStrip lamps={lamps} next={next} current={tab} onGo={goTo} />

      <div className="page-tabs" role="tablist" aria-label="Repository sections">
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            id={`tab-${entry.id}`}
            aria-selected={tab === entry.id}
            aria-controls="tab-panel"
            className={tab === entry.id ? 'active' : ''}
            onClick={() => goTo(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </div>

      <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="tab-panel">
        {tab === 'overview' && overviewTab}
        {tab === 'agents' && agentsTab}
        {tab === 'gates' && (
          <>
            <PipelinePanel binding={binding} models={models} patch={patch} />
            <BaselinePanel binding={binding} patch={patch} />
            <ReviewPolicyPanel reviewPolicy={reviewPolicy} patch={patch} />
            <OfflinePanel binding={binding} status={policy} patch={patch} />
          </>
        )}
        {tab === 'skills' && (
          <>
            <SkillGovernancePanel binding={binding} skills={skills} busy={busy} guard={guard} />
            <McpAccessPanel
              repositoryPath={binding.repositoryPath}
              access={binding.mcpAccess ?? []}
              onChange={(mcpAccess) => patch({ mcpAccess })}
            />
          </>
        )}
        {tab === 'checks' && (
          <>
            {deployment ? (
              <EffectivePermissions report={deployment.verification} />
            ) : (
              <p className="empty">Publish once to see what OpenCode actually resolved for each agent.</p>
            )}
            <ProbePanel binding={binding} />
          </>
        )}
      </div>
    </>
  )
}
