import { useEffect, useRef, useState } from 'react'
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
import { SkillCatalogPanel } from './SkillCatalogPanel'
import { AgentEditor, type AgentSection } from './AgentEditor'
import { EffectiveConfiguration } from './runtime/EffectiveConfiguration'
import { PublishDialog } from './runtime/PublishDialog'
import { RuntimeTab } from './runtime/RuntimeTab'
import { MemoryPanel } from './MemoryPanel'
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
  { id: 'runtime', label: 'Runtime' },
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
  // Kept while switching agents, so comparing one setting across agents stays on the same section.
  const [agentSection, setAgentSection] = useState<AgentSection>('model')
  const [task, setTask] = useState('')
  const [publishing, setPublishing] = useState(false)
  const taskInput = useRef<HTMLInputElement>(null)
  const [focusTask, setFocusTask] = useState(0)
  useEffect(() => {
    if (focusTask > 0) taskInput.current?.focus()
  }, [focusTask])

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
  const enforcement = lamps.find((lamp) => lamp.id === 'enforcement')
  const needsAttention = lamps.some((lamp) => lamp.state === 'attention' || lamp.state === 'blocked')
  const status =
    emergency || binding.status === 'revoked'
      ? { tone: 'blocked', label: emergency ? 'Emergency deny' : 'Revoked' }
      : binding.status !== 'published'
        ? { tone: 'idle', label: 'Not enforced' }
        : needsAttention || enforcement?.state !== 'ok'
          ? { tone: 'attention', label: `Enforced v${binding.policyVersion}, needs attention` }
          : { tone: 'ok', label: `Enforced v${binding.policyVersion}` }
  const reviewPolicy = binding.reviewPolicy ?? { assertionChanges: true, sensitivePaths: [] }
  const revokedSkills = binding.revokedSkills ?? []

  const agentsTab = (
    <>
      <TemplatePanel binding={binding} tower={tower} />

      <section className="panel agents-panel">
        <h3 className="sr-only">Agents</h3>
        <div className="agents-layout">
          <nav className="tabs agent-list" aria-label="Agents">
            {binding.agents.map((agent) => (
              <button
                type="button"
                key={agent.id}
                className={agent.id === agentId ? 'active' : ''}
                aria-label={agent.name}
                aria-describedby={`agent-meta-${agent.id}`}
                aria-current={agent.id === agentId ? 'true' : undefined}
                onClick={() => setAgentId(agent.id)}
              >
                <span className="agent-name">{agent.name}</span>
                <span className="agent-meta" id={`agent-meta-${agent.id}`}>
                  {agent.model ? agent.model.split('/').pop() : 'default model'}
                  {agent.skills.length > 0 &&
                    ` · ${agent.skills.length} skill${agent.skills.length === 1 ? '' : 's'}`}
                </span>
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
                section={agentSection}
                onSection={setAgentSection}
                onChange={(next) =>
                  patch({
                    agents: binding.agents.map((entry) => (entry.id === next.id ? next : entry)),
                  })
                }
              >
                <InstructionHistory binding={binding} agentId={agentId} guard={guard} />
                <label className="inline">
                  <input
                    type="checkbox"
                    aria-label="Require approval of instruction changes"
                    checked={binding.governance?.requireInstructionApproval ?? false}
                    onChange={(event) =>
                      patch({ governance: { requireInstructionApproval: event.target.checked } })
                    }
                  />
                  Require a second person to approve instruction changes before publishing
                </label>
              </AgentEditor>
            ))}
        </div>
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

      <section className="panel">
        <h3>Run a task</h3>
        {!canRun && !stale && !emergency && (
          <p className="hint">Publish the binding and pass verification before starting a run.</p>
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
          <button
            type="button"
            className="danger quiet"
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
          <button
            type="button"
            className={canRun ? '' : 'primary'}
            disabled={busy !== null || binding.status === 'revoked'}
            onClick={() => setPublishing(true)}
          >
            {busy === 'publish' ? 'Publishing…' : 'Publish and enforce'}
          </button>
          {canRun && (
            <button
              type="button"
              className="primary"
              onClick={() => {
                goTo('overview')
                setFocusTask((count) => count + 1)
              }}
            >
              Start a run
            </button>
          )}
        </div>
      </header>

      {publishing && (
        <PublishDialog
          binding={binding}
          onClose={() => setPublishing(false)}
          onConfirm={() => {
            setPublishing(false)
            void guard('publish', () => api.publish(binding.id))
          }}
        />
      )}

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
            <MemoryPanel bindingId={binding.id} guard={guard} />
          </>
        )}
        {tab === 'skills' && (
          <>
            <SkillCatalogPanel binding={binding} skills={skills} busy={busy} guard={guard} />
            <SkillGovernancePanel binding={binding} skills={skills} busy={busy} guard={guard} />
            <McpAccessPanel
              repositoryPath={binding.repositoryPath}
              access={binding.mcpAccess ?? []}
              onChange={(mcpAccess) => patch({ mcpAccess })}
            />
          </>
        )}
        {tab === 'runtime' && <RuntimeTab binding={binding} />}
        {tab === 'checks' && (
          <>
            {deployment ? (
              <EffectiveConfiguration binding={binding} report={deployment.verification} />
            ) : (
              <p className="empty">Publish once to see what the runtime resolved for each agent.</p>
            )}
            <ProbePanel binding={binding} />
          </>
        )}
      </div>
    </>
  )
}
