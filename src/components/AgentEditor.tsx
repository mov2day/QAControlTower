import { useEffect, useState, type ReactNode } from 'react'
import { api } from '../api'
import { PRESETS, type AgentRulesCheck } from '../lib/rules'
import { SITE_PACKS } from '../lib/sites'
import type { AgentConfig, ProviderModel, SkillRef } from '../types'
import { RulesEditor } from './RulesEditor'
import { ConfirmDialog } from './ui/ConfirmDialog'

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
  section: AgentSection
  onSection: (section: AgentSection) => void
  onChange: (agent: AgentConfig) => void
  /** Shown under the instruction: its history and approval settings. */
  children?: ReactNode
}

export type AgentSection = 'model' | 'access' | 'instruction'

const SECTIONS: { id: AgentSection; label: string }[] = [
  { id: 'model', label: 'Model and skills' },
  { id: 'access', label: 'Access rules' },
  { id: 'instruction', label: 'Instruction' },
]

/** One skill as a compact row; its description opens on request instead of filling the list. */
function SkillRow({
  skill,
  revoked,
  checked,
  onToggle,
}: {
  skill: SkillRef
  revoked: boolean
  checked: boolean
  onToggle: () => void
}) {
  const [open, setOpen] = useState(false)
  const descriptionId = `skill-about-${skill.id}`
  return (
    <li className={`skill-row${revoked ? ' revoked' : ''}${open ? ' open' : ''}`}>
      <label>
        <input type="checkbox" disabled={revoked} checked={checked} onChange={onToggle} />
        <span className="skill-id">{skill.id}</span>
        <span className={`source ${skill.source}`}>
          {revoked ? 'revoked' : skill.builtIn ? 'built-in' : skill.source}
        </span>
      </label>
      {skill.description && (
        <>
          <span className="skill-preview" aria-hidden="true">
            {skill.description}
          </span>
          <button
            type="button"
            className="disclose"
            aria-expanded={open}
            aria-controls={descriptionId}
            aria-label={`About ${skill.id}`}
            onClick={() => setOpen((value) => !value)}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" />
            </svg>
          </button>
          {open && (
            <p className="skill-about" id={descriptionId}>
              {skill.description}
            </p>
          )}
        </>
      )}
    </li>
  )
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
  section,
  onSection,
  onChange,
  children,
}: Props) {
  const check = useRulesCheck(bindingId, agent, layerKey)
  // The agent whose rules are about to replace this one's, while the person confirms.
  const [copying, setCopying] = useState<string | null>(null)
  const set = (patch: Partial<AgentConfig>) => onChange({ ...agent, ...patch })
  // A model this runtime does not offer (an alias, or one kept from another runtime) stays visible, with why.
  const foreignModel =
    Boolean(agent.model) && models.length > 0 && !models.some((model) => model.id === agent.model)
  const setAuthority = (patch: Partial<AgentConfig['authority']>) =>
    onChange({ ...agent, authority: { ...agent.authority, ...patch } })

  const copyFrom = (peerId: string) => {
    const peer = peers.find((entry) => entry.id === peerId)
    if (!peer) return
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

  const copySource = peers.find((entry) => entry.id === copying)

  return (
    <div className="agent-editor">
      {copySource && (
        <ConfirmDialog
          title={`Replace ${agent.name}'s access rules?`}
          confirmLabel={`Copy from ${copySource.name}`}
          onClose={() => setCopying(null)}
          onConfirm={() => {
            copyFrom(copySource.id)
            setCopying(null)
          }}
        >
          <p>
            {agent.name} gets {copySource.name}'s read, edit, command and web rules. The Tower's own
            protections on {agent.name} stay.
          </p>
        </ConfirmDialog>
      )}
      <header>
        <h3>{agent.name}</h3>
        <p>{agent.description}</p>
      </header>

      <div className="section-tabs" role="tablist" aria-label={`${agent.name} settings`}>
        {SECTIONS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            id={`agent-tab-${entry.id}`}
            aria-selected={section === entry.id}
            aria-controls="agent-section"
            className={section === entry.id ? 'active' : ''}
            onClick={() => onSection(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </div>

      <div
        id="agent-section"
        role="tabpanel"
        aria-labelledby={`agent-tab-${section}`}
        className="agent-section"
      >
        {section === 'model' && (
          <>
            <div className="field">
              <label htmlFor={`model-${agent.id}`}>Model</label>
              <select
                id={`model-${agent.id}`}
                value={agent.model ?? ''}
                onChange={(event) => set({ model: event.target.value || null })}
              >
                <option value="">Inherit binding default</option>
                {foreignModel && <option value={agent.model!}>{agent.model} (not available here)</option>}
                {models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.id}
                  </option>
                ))}
              </select>
              {foreignModel && (
                <p className="hint warn-text" role="note">
                  {agent.model} is not one of this runtime’s models
                  {/^(sonnet|opus|haiku|fable|inherit)$/.test(agent.model!)
                    ? ': it is an alias, which the machine’s settings can point at another model. Pick a full model id.'
                    : '. Pick one from the list.'}
                </p>
              )}
              {agent.id === 'reviewer' && (
                <p className="hint">
                  Required when auto review is on, and must differ from every reviewed stage's model. A
                  different vendor gives the most independent review.
                </p>
              )}
            </div>

            <div className="field">
              <label id={`skills-${agent.id}`}>Skills</label>
              <p className="hint">
                {skills.length > 0 &&
                  `${agent.skills.filter((id) => skills.some((skill) => skill.id === id)).length} of ${skills.length} selected. `}
                Unselected skills are denied and hidden from the agent at runtime.
              </p>
              {skills.length === 0 ? (
                <p className="empty">No skills discovered for this repository.</p>
              ) : (
                <ul className="skill-list" aria-labelledby={`skills-${agent.id}`}>
                  {skills.map((skill) => {
                    const revoked = revokedSkills.includes(skill.id)
                    return (
                      <SkillRow
                        key={skill.id}
                        skill={skill}
                        revoked={revoked}
                        checked={!revoked && agent.skills.includes(skill.id)}
                        onToggle={() => toggleSkill(skill.id)}
                      />
                    )
                  })}
                </ul>
              )}
            </div>
          </>
        )}
        {section === 'access' && (
          <>
            <div className="field copy-rules">
              <label htmlFor={`copy-${agent.id}`}>Copy access rules from another agent</label>
              <div className="row">
                <select
                  id={`copy-${agent.id}`}
                  value=""
                  onChange={(event) => setCopying(event.target.value || null)}
                >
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
            {agent.role === 'web-reader' &&
              agent.authority.webfetch.default === 'deny' &&
              agent.authority.webfetch.allow.length === 0 && (
                <p className="hint warn-text" role="note">
                  Web access is off, so Research and every other agent cannot reach the internet. Add the
                  sites below, or{' '}
                  <button
                    type="button"
                    className="link"
                    onClick={() => setAuthority({ webfetch: { default: 'allow', allow: [], deny: [] } })}
                  >
                    allow all web access
                  </button>
                  . Publish afterwards for it to take effect.
                </p>
              )}
            <RulesEditor
              kind="webfetch"
              label="Allowed sites"
              hint="Sites the agent may fetch: a whole site, all subdomains (*.example.com) or one section. Only the web reader can reach the network at all."
              presets={SITE_PACKS}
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
          </>
        )}
        {section === 'instruction' && (
          <>
            <div className="field">
              <label htmlFor={`prompt-${agent.id}`}>System instruction</label>
              <textarea
                id={`prompt-${agent.id}`}
                rows={10}
                value={agent.prompt}
                onChange={(event) => set({ prompt: event.target.value })}
              />
            </div>
            {children}
          </>
        )}
      </div>
    </div>
  )
}
