import { useState } from 'react'
import type { AgentConfig, PatternPolicy, ProviderModel, SkillRef } from '../types'

interface Props {
  agent: AgentConfig
  skills: SkillRef[]
  revokedSkills: string[]
  models: ProviderModel[]
  onChange: (agent: AgentConfig) => void
}

function PatternList({
  label,
  hint,
  policy,
  onChange,
}: {
  label: string
  hint: string
  policy: PatternPolicy
  onChange: (policy: PatternPolicy) => void
}) {
  const [draft, setDraft] = useState('')

  const add = () => {
    const value = draft.trim()
    if (!value || policy.allow.includes(value)) return
    onChange({ ...policy, allow: [...policy.allow, value] })
    setDraft('')
  }

  return (
    <div className="field">
      <label>{label}</label>
      <p className="hint">{hint}</p>
      <div className="row">
        <select
          value={policy.default}
          onChange={(event) =>
            onChange({ ...policy, default: event.target.value as PatternPolicy['default'] })
          }
        >
          <option value="deny">default deny</option>
          <option value="allow">default allow</option>
        </select>
        <input
          value={draft}
          placeholder="add an allowed pattern"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && add()}
        />
        <button type="button" onClick={add}>
          Add
        </button>
      </div>
      <ul className="tags">
        {policy.allow.map((pattern) => (
          <li key={pattern} className="tag allow">
            <code>{pattern}</code>
            <button
              type="button"
              aria-label={`Remove ${pattern}`}
              onClick={() =>
                onChange({ ...policy, allow: policy.allow.filter((item) => item !== pattern) })
              }
            >
              ×
            </button>
          </li>
        ))}
        {policy.deny.map((pattern) => (
          <li key={pattern} className="tag deny" title="Hard deny, always applied">
            <code>{pattern}</code>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function AgentEditor({ agent, skills, revokedSkills, models, onChange }: Props) {
  const set = (patch: Partial<AgentConfig>) => onChange({ ...agent, ...patch })
  const setAuthority = (patch: Partial<AgentConfig['authority']>) =>
    onChange({ ...agent, authority: { ...agent.authority, ...patch } })

  const toggleSkill = (id: string) =>
    set({
      skills: agent.skills.includes(id)
        ? agent.skills.filter((item) => item !== id)
        : [...agent.skills, id],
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
            Required when auto review is on, and must differ from every reviewed stage's model.
            A different vendor gives the most independent review.
          </p>
        )}
      </div>

      <div className="field">
        <label>Skills</label>
        <p className="hint">
          Unselected skills are denied and hidden from the agent at runtime.
        </p>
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

      <PatternList
        label="Editable paths"
        hint="Repository-relative globs this agent may write to."
        policy={agent.authority.edit}
        onChange={(edit) => setAuthority({ edit })}
      />
      <PatternList
        label="Readable paths"
        hint="Reads outside these patterns are denied."
        policy={agent.authority.read}
        onChange={(read) => setAuthority({ read })}
      />
      <PatternList
        label="Shell commands"
        hint="Exact command allowlist. Use * for a suffix wildcard."
        policy={agent.authority.bash}
        onChange={(bash) => setAuthority({ bash })}
      />
      <PatternList
        label="Network destinations"
        hint="URLs the agent may fetch."
        policy={agent.authority.webfetch}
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
