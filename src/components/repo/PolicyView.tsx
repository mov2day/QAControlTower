import { useState } from 'react'
import { Link } from 'react-router'
import type { Tower } from '../../hooks/useTower'
import { changesBySection, type PolicyChange } from '../../lib/policy-diff'
import { POLICY_SECTIONS, repoPath, type Lamp, type NextStep, type PolicySection } from '../../lib/readiness'
import { DEFAULT_RUNTIME, type Binding, type PolicyFileStatus, type ProviderModel, type SkillRef } from '../../types'
import { AgentEditor, type AgentSection } from '../AgentEditor'
import { BaselinePanel, OutputFoldersPanel } from '../BaselinePanel'
import { InstructionHistory } from '../InstructionHistory'
import { McpAccessPanel } from '../McpAccessPanel'
import { PluginsPanel } from '../PluginsPanel'
import { MemoryPanel } from '../MemoryPanel'
import { OfflinePanel } from '../OfflinePanel'
import { PipelinePanel } from '../PipelinePanel'
import { ProbePanel } from '../ProbePanel'
import { ReviewPolicyPanel } from '../ReviewPolicyPanel'
import { SkillCatalogPanel } from '../SkillCatalogPanel'
import { SkillGovernancePanel } from '../SkillGovernancePanel'
import { StatusStrip } from '../StatusStrip'
import { TemplatePanel } from '../TemplatePanel'
import { EffectiveConfiguration } from '../runtime/EffectiveConfiguration'
import { ChangeList } from '../runtime/PublishDialog'
import { RuntimeCoveragePanel } from '../runtime/RuntimeCoveragePanel'
import { RuntimeTab } from '../runtime/RuntimeTab'
import { SectionNav } from '../ui/SectionNav'
import { PolicySummary } from './PolicySummary'

interface Props {
  binding: Binding
  section: PolicySection
  skills: SkillRef[]
  models: ProviderModel[]
  policy: PolicyFileStatus | null
  lamps: Lamp[]
  next: NextStep
  /** What differs from the enforced policy, or null when that cannot be listed. */
  changes: PolicyChange[] | null
  orgPolicyHash?: string
  tower: Tower
}

/** Everything that decides what agents may do in a repository, one section at a time. */
export function PolicyView({
  binding,
  section,
  skills,
  models,
  policy,
  lamps,
  next,
  changes,
  orgPolicyHash,
  tower,
}: Props) {
  const { guard, busy } = tower
  const [agentId, setAgentId] = useState<string>('research')
  // Kept while switching agents, so comparing one setting across agents stays on the same section.
  const [agentSection, setAgentSection] = useState<AgentSection>('model')
  const patch = (next: Partial<Binding>) => tower.patchBinding(binding.id, next)
  const counts = changesBySection(changes ?? [])
  const deployment = binding.lastDeployment ?? null
  const reviewPolicy = binding.reviewPolicy ?? { assertionChanges: true, sensitivePaths: [] }
  const revokedSkills = binding.revokedSkills ?? []
  const current = POLICY_SECTIONS.find((entry) => entry.id === section)!
  const neverPublished = binding.status === 'draft' && !deployment

  return (
    <div className="policy-layout">
      <SectionNav
        label="Policy sections"
        current={section}
        items={POLICY_SECTIONS.map((entry) => ({
          id: entry.id,
          label: entry.label,
          to: repoPath.policy(binding.id, entry.id),
          count: counts[entry.id],
          countLabel: 'unpublished',
        }))}
      />

      <div className="policy-body">
        <header className="section-head">
          <h3>{current.label}</h3>
          <p>{current.about}</p>
        </header>

        {section === 'summary' && (
          <div className="stack">
            {neverPublished && (
              <p className="notice">
                No policy is enforced here yet. <Link to={repoPath.setup(binding.id)}>Use guided setup</Link>,
                or edit the sections and publish when ready.
              </p>
            )}
            <StatusStrip lamps={lamps} next={next} toSection={(id) => repoPath.policy(binding.id, id)} />
            {changes && changes.length > 0 && (
              <section className="panel" aria-labelledby="pending-heading">
                <h4 id="pending-heading">Saved but not enforced</h4>
                <ChangeList changes={changes} />
              </section>
            )}
            <section className="panel" aria-labelledby="digest-heading">
              <h4 id="digest-heading">
                {neverPublished ? 'The policy as it stands' : 'The policy as saved'}
              </h4>
              <PolicySummary binding={binding} editable={binding.status !== 'revoked'} />
            </section>
          </div>
        )}

        {section === 'access' && (
          <div className="stack">
            <BaselinePanel binding={binding} patch={patch} />
            <OutputFoldersPanel binding={binding} patch={patch} />
          </div>
        )}

        {section === 'agents' && (
          <div className="stack">
            <TemplatePanel binding={binding} tower={tower} />
            <section className="panel agents-panel">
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
                      onChange={(changed) =>
                        patch({
                          agents: binding.agents.map((entry) => (entry.id === changed.id ? changed : entry)),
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
          </div>
        )}

        {section === 'pipeline' && (
          <div className="stack">
            <PipelinePanel binding={binding} models={models} patch={patch} />
            <ReviewPolicyPanel reviewPolicy={reviewPolicy} patch={patch} />
          </div>
        )}

        {section === 'skills' && (
          <div className="stack">
            <SkillCatalogPanel binding={binding} skills={skills} busy={busy} guard={guard} />
            <SkillGovernancePanel binding={binding} skills={skills} busy={busy} guard={guard} />
            <PluginsPanel
              repositoryPath={binding.repositoryPath}
              runtime={binding.runtime ?? DEFAULT_RUNTIME}
              access={binding.mcpAccess ?? []}
              pluginAccess={binding.pluginAccess ?? []}
              warnings={deployment?.verification.warnings}
              onChange={(grants) => patch(grants)}
            />
            <McpAccessPanel
              repositoryPath={binding.repositoryPath}
              access={binding.mcpAccess ?? []}
              onChange={(mcpAccess) => patch({ mcpAccess })}
            />
          </div>
        )}

        {section === 'runtime' && (
          <div className="stack">
            <RuntimeTab binding={binding} />
            <RuntimeCoveragePanel binding={binding} tower={tower} />
            <OfflinePanel binding={binding} status={policy} patch={patch} />
            <MemoryPanel bindingId={binding.id} guard={guard} />
          </div>
        )}

        {section === 'checks' && (
          <div className="stack">
            {deployment ? (
              <>
                {(deployment.verification.warnings ?? []).length > 0 && (
                  <section className="panel">
                    <h3>Publish warnings</h3>
                    <ul className="skill-list">
                      {deployment.verification.warnings!.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  </section>
                )}
                <EffectiveConfiguration binding={binding} report={deployment.verification} />
              </>
            ) : (
              <p className="empty">Publish once to see what the runtime resolved for each agent.</p>
            )}
            <ProbePanel binding={binding} />
          </div>
        )}
      </div>
    </div>
  )
}
