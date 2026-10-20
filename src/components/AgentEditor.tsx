import { useEffect, useState } from 'react'
import { api } from '../api'
import { PRESETS, type AgentRulesCheck } from '../lib/rules'
import type { AgentConfig, ProviderModel, SkillRef } from '../types'
import { RulesEditor } from './RulesEditor'

interface Props {
  bindingId: string
  agent: AgentConfig
  /** Other agents in the binding, to copy access rules from. */
  peers: AgentConfig[]
  /** Changes when the organisation policy or repository baseline changes, so rule checks refresh. */
  layerKey: string
  skills: SkillRef[]
  revokedSkills: string[]
  models: ProviderModel[]
  onChange: (agent: AgentConfig) => void
}

/** What each kind of access means for this agent, re-checked whenever its rules or the layers above them change. */
function useRulesCheck(bindingId: string, agent: AgentConfig, layerKey: string) {
  const [check, setCheck] = useState<AgentRulesCheck | null>(null)
  const signature = JSON.stringify(agent.authority)
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      api
        .rulesCheck(bindingId, agent.id, agent.authority)
        .then((next) => live && setCheck(next))
        .catch(() => live && setCheck(null))
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
    // agent.authority is represented by its signature
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bindingId, agent.id, signature, layerKey])
  return check
}

export function AgentEditor({
  bindingId,
  agent,
  peers,
  layerKey,
  skills,
  revokedSkills,
  models,
  onChange,
}: Props) {
  const check = useRulesCheck(bindingId, agent, layerKey)
  const set = (patch: Partial<AgentConfig>) => onChange({ ...agent, ...patch })
  const setAuthority = (patch: Partial<AgentConfig['authority']>) =>
    onChange({ ...agent, authority: { ...agent.authority, ...patch } })

  const copyFrom = (peerId: string) => {
    const peer = peers.find((entry) => entry.id === peerId)
    if (!peer) return
    if (!window.confirm(`Replace ${agent.name}'s access rules with ${peer.name}'s?`)) return
    // The Tower's own protections stay on this agent whatever the other agent had.
    const protectedBy = (kind: 'read' | 'edit' | 'bash') =>
      new Set(
        check?.[kind].rows.filter((row) => row.layer === 'builtin').map((row) => row.pattern) ??
          agent.authority[kind].deny,
      )
    const merged = (kind: 'read' | 'edit' | 'bash') => ({
      ...peer.authority[kind],
      deny: [
        ...new Set([
          ...peer.authority[kind].deny,
          ...agent.authority[kind].deny.filter((item) => protectedBy(kind).has(item)),
        ]),
      ],
    })
    setAuthority({
      read: merged('read'),
      edit: merged('edit'),
      bash: merged('bash'),
      webfetch: { ...peer.authority.webfetch },
    })
  }

  const toggleSkill = (id: string) =>
    set({
      skills: agent.skills.includes(id) ? agent.skills.filter((item) => item !== id) : [...agent.skills, id],
    })

  return (
    <div className="agent-editor">
      <header>
        <h3>{agent.name}</h3>
        <p>{agent.description}</p>
      </header>

      <div className="field">
        <label htmlFor={`model-${agent.id}`}>Model</label>
        <select
          id={`model-${agent.id}`}
          value={agent.model ?? ''}
          onChange={(event) => set({ model: event.target.value || null })}
        >
          <option value="">Inherit binding default</option>
          {models.map((model) => (
            <option key={model.id} value={model.id}>
              {model.id}
            </option>
          ))}
        </select>
        {agent.id === 'reviewer' && (
          <p className="hint">
            Required when auto review is on, and must differ from every reviewed stage's model. A different
            vendor gives the most independent review.
          </p>
        )}
      </div>

      <div className="field">
        <label>Skills</label>
        <p className="hint">Unselected skills are denied and hidden from the agent at runtime.</p>
        {skills.length === 0 ? (
          <p className="empty">No skills discovered for this repository.</p>
        ) : (
          <ul className="skill-list">
            {skills.map((skill) => {
              const revoked = revokedSkills.includes(skill.id)
              return (
                <li key={skill.id} className={revoked ? 'revoked' : ''}>
                  <label>
                    <input
                      type="checkbox"
                      disabled={revoked}
                      checked={!revoked && agent.skills.includes(skill.id)}
                      onChange={() => toggleSkill(skill.id)}
                    />
                    <span className="skill-id">{skill.id}</span>
                    <span className={`source ${skill.source}`}>{revoked ? 'revoked' : skill.source}</span>
                  </label>
                  <p className="hint">{skill.description}</p>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="field copy-rules">
        <label htmlFor={`copy-${agent.id}`}>Copy access rules from another agent</label>
        <div className="row">
          <select id={`copy-${agent.id}`} defaultValue="" onChange={(event) => copyFrom(event.target.value)}>
            <option value="">Choose an agent…</option>
            {peers
              .filter((peer) => peer.id !== agent.id)
              .map((peer) => (
                <option key={peer.id} value={peer.id}>
                  {peer.name}
                </option>
              ))}
          </select>
        </div>
        <p className="hint">
          Replaces this agent's read, edit, shell and network rules. The Tower's own protections stay.
        </p>
      </div>

      <RulesEditor
        kind="edit"
        label="Editable paths"
        hint="Repository-relative globs this agent may write to. Deny always beats allow."
        agentId={agent.id}
        bindingId={bindingId}
        policy={agent.authority.edit}
        check={check?.edit ?? null}
        presets={PRESETS}
        onChange={(edit) => setAuthority({ edit })}
      />
      <RulesEditor
        kind="read"
        label="Readable paths"
        hint="What this agent may read. Secrets and keys are always protected."
        agentId={agent.id}
        bindingId={bindingId}
        policy={agent.authority.read}
        check={check?.read ?? null}
        onChange={(read) => setAuthority({ read })}
      />
      <RulesEditor
        kind="bash"
        label="Shell commands"
        hint="Exact commands, or a prefix ending in *. Anything else is refused."
        agentId={agent.id}
        bindingId={bindingId}
        policy={agent.authority.bash}
        check={check?.bash ?? null}
        onChange={(bash) => setAuthority({ bash })}
      />
      <RulesEditor
        kind="webfetch"
        label="Network destinations"
        hint="URLs the agent may fetch. Only the web reader can reach the network at all."
        agentId={agent.id}
        bindingId={bindingId}
        policy={agent.authority.webfetch}
        check={check?.webfetch ?? null}
        onChange={(webfetch) => setAuthority({ webfetch })}
      />

      <div className="field">
        <label>Delegation</label>
        <label className="inline">
          <input
            type="checkbox"
            checked={agent.authority.delegation.enabled}
            onChange={(event) =>
              setAuthority({
                delegation: { ...agent.authority.delegation, enabled: event.target.checked },
              })
            }
          />
          Allow this agent to spawn subagents
        </label>
      </div>

      <div className="field">
        <label htmlFor={`prompt-${agent.id}`}>System instruction</label>
        <textarea
          id={`prompt-${agent.id}`}
          rows={10}
          value={agent.prompt}
          onChange={(event) => set({ prompt: event.target.value })}
        />
      </div>
    </div>
  )
}
