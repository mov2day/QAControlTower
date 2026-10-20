import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, AuthError, setToken } from './api'
import { AgentEditor } from './components/AgentEditor'
import { AccessPanel } from './components/AccessPanel'
import { EffectivePermissions } from './components/EffectivePermissions'
import { McpAccessPanel } from './components/McpAccessPanel'
import { RunTimeline } from './components/RunTimeline'
import { SignIn } from './components/SignIn'
import {
  STAGES,
  type Binding,
  type Principal,
  type ProviderModel,
  type Repository,
  type SkillRef,
  type Stage,
  type TowerState,
} from './types'

const EMPTY: TowerState = {
  bindings: [],
  runs: [],
  audit: [],
  settings: { repositoryRoots: [] },
}

export default function App() {
  const [me, setMe] = useState<Principal | null>(null)
  const [checked, setChecked] = useState(false)
  const [notice, setNotice] = useState<string | undefined>()

  useEffect(() => {
    api
      .me()
      .then(setMe)
      .catch(() => undefined)
      .finally(() => setChecked(true))
  }, [])

  const signOut = useCallback((reason?: string) => {
    setToken(null)
    setMe(null)
    setNotice(reason)
  }, [])

  if (!checked) return null
  if (!me) return <SignIn onSignedIn={setMe} notice={notice} />
  return <Tower me={me} onSignOut={signOut} />
}

function Tower({ me, onSignOut }: { me: Principal; onSignOut: (reason?: string) => void }) {
  const [state, setState] = useState<TowerState>(EMPTY)
  const [repositories, setRepositories] = useState<Repository[]>([])
  const [skills, setSkills] = useState<SkillRef[]>([])
  const [models, setModels] = useState<ProviderModel[]>([])
  const [bindingId, setBindingId] = useState<string | null>(null)
  const [agentId, setAgentId] = useState<string>('research')
  const [task, setTask] = useState('')
  const [sensitiveDraft, setSensitiveDraft] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const saves = useRef<Promise<unknown>>(Promise.resolve())
  const pendingSaves = useRef(0)

  const binding = useMemo(
    () => state.bindings.find((entry) => entry.id === bindingId) ?? null,
    [state.bindings, bindingId],
  )

  const refresh = useCallback(async () => {
    try {
      const next = await api.state()
      if (pendingSaves.current === 0) setState(next)
    } catch (caught) {
      if (caught instanceof AuthError) return onSignOut('Your token is no longer valid. Sign in again.')
      setError(caught instanceof Error ? caught.message : 'Cannot reach the Control Tower API.')
    }
  }, [onSignOut])

  useEffect(() => {
    void refresh()
    void api
      .repositories()
      .then(setRepositories)
      .catch(() => undefined)
    const timer = setInterval(refresh, 2000)
    return () => clearInterval(timer)
  }, [refresh])

  useEffect(() => {
    if (!binding) return
    void api
      .skills(binding.repositoryPath)
      .then(setSkills)
      .catch(() => setSkills([]))
    void api
      .models(binding.repositoryPath)
      .then(setModels)
      .catch(() => setModels([]))
  }, [binding?.repositoryPath])

  const guard = async (label: string, action: () => Promise<unknown>) => {
    setBusy(label)
    setError(null)
    try {
      await action()
      await refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Request failed.')
    } finally {
      setBusy(null)
    }
  }

  const openRepository = (repository: Repository) =>
    guard('open', async () => {
      const created = await api.createBinding(repository)
      setBindingId(created.id)
    })

  const patch = (changes: Partial<Binding>) => {
    if (!binding) return
    // Applied locally first so the next edit builds on this one, not on stale server state.
    setState((current) => ({
      ...current,
      bindings: current.bindings.map((entry) => (entry.id === binding.id ? { ...entry, ...changes } : entry)),
    }))
    return guard('save', () => {
      pendingSaves.current += 1
      const save = saves.current
        .catch(() => undefined)
        .then(() => api.saveBinding(binding.id, changes))
        .finally(() => {
          pendingSaves.current -= 1
        })
      saves.current = save
      return save
    })
  }

  const runs = state.runs.filter((run) => run.bindingId === bindingId)
  const deployment = binding?.lastDeployment ?? null
  const stale = deployment !== null && (deployment.compilerVersion ?? 1) < (state.compilerVersion ?? 1)
  const canRun = binding?.status === 'published' && deployment?.verification.ok === true && !stale
  const reviewPolicy = binding?.reviewPolicy ?? { assertionChanges: true, sensitivePaths: [] }
  const revokedSkills = binding?.revokedSkills ?? []
  const governedSkills = skills.filter(
    (skill) =>
      revokedSkills.some((entry) => entry.id === skill.id) ||
      binding?.agents.some((agent) => agent.skills.includes(skill.id)),
  )

  const addSensitivePath = () => {
    const value = sensitiveDraft.trim()
    if (!value || reviewPolicy.sensitivePaths.includes(value)) return
    void patch({ reviewPolicy: { ...reviewPolicy, sensitivePaths: [...reviewPolicy.sensitivePaths, value] } })
    setSensitiveDraft('')
  }

  return (
    <div className="shell">
      <header className="top">
        <h1>QA Control Tower</h1>
        <p>Govern OpenCode agents per repository: instruction, skills, authority, review gates.</p>
        <p className="whoami">
          {me.name} · {me.role}{' '}
          <button type="button" onClick={() => onSignOut()}>
            Sign out
          </button>
        </p>
      </header>

      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}

      <div className="layout">
        <aside className="repositories">
          <h2>Repositories</h2>
          <ul>
            {repositories.map((repository) => {
              const bound = state.bindings.find((entry) => entry.repositoryPath === repository.path)
              return (
                <li key={repository.path}>
                  <button
                    type="button"
                    className={bindingId && bound?.id === bindingId ? 'active' : ''}
                    onClick={() => openRepository(repository)}
                  >
                    <span className="name">{repository.name}</span>
                    {bound && (
                      <span className={`badge ${bound.status}`}>
                        {bound.status === 'published' ? `v${bound.policyVersion}` : bound.status}
                      </span>
                    )}
                  </button>
                </li>
              )
            })}
            {repositories.length === 0 && <li className="empty">No git repositories found.</li>}
          </ul>
        </aside>

        <main>
          {!binding ? (
            <p className="empty">Select a repository to configure its governed agents.</p>
          ) : (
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

              {binding.revocation && (
                <div className="banner warn">
                  Revoked {new Date(binding.revocation.at).toLocaleString()}: {binding.revocation.reason}
                </div>
              )}

              <section className="panel">
                <h3>Pipeline and review gates</h3>
                <p className="hint">
                  A blocking gate pauses the pipeline between stages. Sessions themselves are never
                  interrupted, so a run cannot stall waiting for an in-session prompt.
                </p>
                <table className="pipeline">
                  <thead>
                    <tr>
                      <th>Stage</th>
                      <th>Agent</th>
                      <th>Enabled</th>
                      <th>Auto review</th>
                      <th>Human review</th>
                    </tr>
                  </thead>
                  <tbody>
                    {STAGES.map((stage) => {
                      const gate = binding.pipeline.find((entry) => entry.stage === stage)
                      if (!gate) return null
                      const update = (changes: Partial<typeof gate>) =>
                        patch({
                          pipeline: binding.pipeline.map((entry) =>
                            entry.stage === stage ? { ...entry, ...changes } : entry,
                          ),
                        })
                      return (
                        <tr key={stage}>
                          <td>{stage}</td>
                          <td>{gate.agentId}</td>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Enable ${stage}`}
                              checked={gate.enabled}
                              onChange={(event) => update({ enabled: event.target.checked })}
                            />
                          </td>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Auto review ${stage}`}
                              checked={gate.autoReview !== false}
                              onChange={(event) => update({ autoReview: event.target.checked })}
                            />
                          </td>
                          <td>
                            <select
                              aria-label={`Review mode for ${stage}`}
                              value={gate.review}
                              onChange={(event) =>
                                update({ review: event.target.value as 'blocking' | 'off' })
                              }
                            >
                              <option value="blocking">blocking</option>
                              <option value="off">off</option>
                            </select>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>

                <div className="row budgets">
                  <label>
                    Budget (minutes)
                    <input
                      type="number"
                      min={1}
                      value={binding.budgets.maxRunMinutes}
                      onChange={(event) =>
                        patch({
                          budgets: {
                            ...binding.budgets,
                            maxRunMinutes: Number(event.target.value),
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    Repair attempts
                    <input
                      type="number"
                      min={0}
                      max={5}
                      value={binding.budgets.maxRepairAttempts}
                      onChange={(event) =>
                        patch({
                          budgets: {
                            ...binding.budgets,
                            maxRepairAttempts: Math.max(0, Number(event.target.value)),
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    Review rounds
                    <input
                      type="number"
                      min={0}
                      max={5}
                      value={binding.budgets.maxReviewRounds ?? 2}
                      onChange={(event) =>
                        patch({
                          budgets: {
                            ...binding.budgets,
                            maxReviewRounds: Math.max(0, Number(event.target.value)),
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    Default model
                    <select
                      value={binding.defaultModel ?? ''}
                      onChange={(event) => patch({ defaultModel: event.target.value || null })}
                    >
                      <option value="">Select a model</option>
                      {models.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.id}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </section>

              <section className="panel">
                <h3>Review policy</h3>
                <p className="hint">
                  These triggers pause the run for a human even when the stage gate is off. They are detected
                  from the diff, not from what the agent says it did.
                </p>
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={reviewPolicy.assertionChanges}
                    onChange={(event) =>
                      patch({ reviewPolicy: { ...reviewPolicy, assertionChanges: event.target.checked } })
                    }
                  />
                  Require review when an existing test assertion is removed or rewritten
                </label>
                <div className="field sensitive-paths">
                  <label htmlFor="sensitive-path">Sensitive paths</label>
                  <div className="row">
                    <input
                      id="sensitive-path"
                      value={sensitiveDraft}
                      placeholder="e.g. src/checkout/**"
                      onChange={(event) => setSensitiveDraft(event.target.value)}
                      onKeyDown={(event) => event.key === 'Enter' && addSensitivePath()}
                    />
                    <button type="button" onClick={addSensitivePath}>
                      Add
                    </button>
                  </div>
                  <ul className="tags">
                    {reviewPolicy.sensitivePaths.map((pattern) => (
                      <li key={pattern} className="tag deny">
                        <code>{pattern}</code>
                        <button
                          type="button"
                          aria-label={`Remove sensitive path ${pattern}`}
                          onClick={() =>
                            patch({
                              reviewPolicy: {
                                ...reviewPolicy,
                                sensitivePaths: reviewPolicy.sensitivePaths.filter(
                                  (item) => item !== pattern,
                                ),
                              },
                            })
                          }
                        >
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>

              <section className="panel skill-governance">
                <h3>Skill governance</h3>
                <p className="hint">
                  Revoking a skill denies it to every agent and republishes immediately. Restoring it takes a
                  separate selection and publish.
                </p>
                <ul>
                  {governedSkills.map((skill) => {
                    const revocation = revokedSkills.find((entry) => entry.id === skill.id)
                    return (
                      <li key={skill.id} className={revocation ? 'revoked' : ''}>
                        <span className="skill-id">{skill.id}</span>
                        {revocation ? (
                          <>
                            <span className="meta">revoked: {revocation.reason}</span>
                            <button
                              type="button"
                              disabled={busy !== null || binding.status === 'revoked'}
                              onClick={() => {
                                const reason = window.prompt(
                                  `Reason for restoring ${skill.id} (8+ characters):`,
                                )
                                if (reason && reason.trim().length >= 8) {
                                  void guard('restore-skill', () =>
                                    api.restoreSkill(binding.id, skill.id, reason.trim()),
                                  )
                                }
                              }}
                            >
                              Restore {skill.id}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="danger"
                            disabled={busy !== null || binding.status === 'revoked'}
                            onClick={() => {
                              const reason = window.prompt(`Reason for revoking ${skill.id} (8+ characters):`)
                              if (reason && reason.trim().length >= 8) {
                                void guard('revoke-skill', () =>
                                  api.revokeSkill(binding.id, skill.id, reason.trim()),
                                )
                              }
                            }}
                          >
                            Revoke {skill.id}
                          </button>
                        )}
                      </li>
                    )
                  })}
                  {governedSkills.length === 0 && (
                    <li className="empty">No skills are selected by any agent.</li>
                  )}
                </ul>
              </section>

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
          )}
        </main>

        <aside className="audit">
          <AccessPanel me={me} />
          <h2>Audit</h2>
          <ul>
            {state.audit.slice(0, 60).map((entry) => (
              <li key={entry.id} className={entry.kind}>
                <span className="when">{new Date(entry.at).toLocaleTimeString()}</span>
                <strong>{entry.title}</strong>
                {entry.actor && <span className="actor"> · {entry.actor}</span>}
                <p>{entry.detail}</p>
                {entry.ruleId && <code>{entry.ruleId}</code>}
              </li>
            ))}
            {state.audit.length === 0 && <li className="empty">No events yet.</li>}
          </ul>
        </aside>
      </div>
    </div>
  )
}
