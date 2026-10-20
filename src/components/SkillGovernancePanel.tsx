import { api } from '../api'
import type { Binding, SkillRef } from '../types'

interface Props {
  binding: Binding
  skills: SkillRef[]
  busy: string | null
  guard: (label: string, action: () => Promise<unknown>) => Promise<void>
}

/** Revoke or restore individual skills for the whole repository. */
export function SkillGovernancePanel({ binding, skills, busy, guard }: Props) {
  const revokedSkills = binding.revokedSkills ?? []
  const governedSkills = skills.filter(
    (skill) =>
      revokedSkills.some((entry) => entry.id === skill.id) ||
      binding.agents.some((agent) => agent.skills.includes(skill.id)),
  )

  return (
    <section className="panel skill-governance">
      <h3>Skill governance</h3>
      <p className="hint">
        Revoking a skill denies it to every agent and republishes immediately. Restoring it takes a separate
        selection and publish.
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
                      const reason = window.prompt(`Reason for restoring ${skill.id} (8+ characters):`)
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
                      void guard('revoke-skill', () => api.revokeSkill(binding.id, skill.id, reason.trim()))
                    }
                  }}
                >
                  Revoke {skill.id}
                </button>
              )}
            </li>
          )
        })}
        {governedSkills.length === 0 && <li className="empty">No skills are selected by any agent.</li>}
      </ul>
    </section>
  )
}
