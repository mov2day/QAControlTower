import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Tower } from '../hooks/useTower'
import type { Binding, ProviderModel, Role, Run, SkillRef, Stage } from '../types'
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

interface Props {
  binding: Binding
  runs: Run[]
  compilerVersion?: number
  orgPolicyHash?: string
  role: Role
  tower: Tower
}

/** One governed repository: pipeline, authority, skills, publishing, revocation and its runs. */
export function BindingPage({ binding, runs, compilerVersion, orgPolicyHash, role, tower }: Props) {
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

  const deployment = binding.lastDeployment ?? null
  const stale = deployment !== null && (deployment.compilerVersion ?? 1) < (compilerVersion ?? 1)
  // Skill folders are executable guidance: a changed one stops runs until someone republishes.
  const skillDrift =
    skills.length === 0
      ? []
      : (deployment?.skills ?? []).filter((deployed) => {
          const current = skills.find((skill) => skill.id === deployed.id)
          return !current || current.hash !== deployed.hash
        })
  // A deployment made under a different organisation policy no longer reflects it.
  const orgStale = deployment !== null && (deployment.orgPolicyHash ?? '') !== (orgPolicyHash ?? '')
  const canRun =
    binding.status === 'published' &&
    deployment?.verification.ok === true &&
    !stale &&
    !orgStale &&
    skillDrift.length === 0
  const reviewPolicy = binding.reviewPolicy ?? { assertionChanges: true, sensitivePaths: [] }
  const revokedSkills = binding.revokedSkills ?? []
  return (
    <>
      <section className="binding-header">
        <div>
          <h2>{binding.repositoryName}</h2>
          <p className="meta">{binding.repositoryPath}</p>
        </div>
        <div className="row">
          <span className={`badge ${binding.status}`}>{binding.status}</span>
          <span className="badge">policy v{binding.policyVersion}</span>
        </div>
      </section>

      {binding.status === 'revoked' && <ReinstatementPanel binding={binding} role={role} tower={tower} />}

      {binding.revocation && (
        <div className="banner warn">
          Revoked {new Date(binding.revocation.at).toLocaleString()}: {binding.revocation.reason}
        </div>
      )}

      {orgStale && binding.status === 'published' && (
        <div className="banner warn" role="status">
          The organisation policy changed since this repository was published. Publish again to apply it; runs
          are blocked until then.
        </div>
      )}

      {skillDrift.length > 0 && (
        <div className="banner warn" role="status">
          Skill content changed since this policy was published (
          {skillDrift.map((entry) => entry.id).join(', ')}). Runs are blocked until you review it and publish
          again.
        </div>
      )}

      <TemplatePanel binding={binding} tower={tower} />

      <PipelinePanel binding={binding} models={models} patch={patch} />

      <ReviewPolicyPanel reviewPolicy={reviewPolicy} patch={patch} />

      <OfflinePanel binding={binding} patch={patch} />

      <SkillGovernancePanel binding={binding} skills={skills} busy={busy} guard={guard} />

      <McpAccessPanel
        repositoryPath={binding.repositoryPath}
        access={binding.mcpAccess ?? []}
        onChange={(mcpAccess) => patch({ mcpAccess })}
      />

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
              agent={agent}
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

      {deployment && <EffectivePermissions report={deployment.verification} />}

      <ProbePanel binding={binding} />

      <section className="panel">
        <h3>Run a task</h3>
        {stale && binding.status === 'published' && (
          <p className="banner warn">
            This repository runs a policy compiled by an older Tower. Publish again to apply current
            protections before starting a run.
          </p>
        )}
        {!canRun && !stale && (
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

      {runs.map((run) => (
        <RunTimeline
          key={run.id}
          run={run}
          onReview={(stage: Stage, decision, note) =>
            guard('review', () => api.review(run.id, stage, decision, note))
          }
          onCancel={() => guard('cancel', () => api.cancelRun(run.id))}
        />
      ))}
    </>
  )
}
