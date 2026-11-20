import { useState } from 'react'
import { api } from '../api'
import type { Binding, SkillRef } from '../types'
import { ConfirmDialog } from './ui/ConfirmDialog'

interface Props {
  binding: Binding
  skills: SkillRef[]
  busy: string | null
  guard: (label: string, action: () => Promise<unknown>) => Promise<void>
}

/** Revoke or restore individual skills for the whole repository. */
export function SkillGovernancePanel({ binding, skills, busy, guard }: Props) {
  const revokedSkills = binding.revokedSkills ?? []
  // The skill being revoked or restored while the person gives the reason.
  const [asking, setAsking] = useState<{ id: string; action: 'revoke' | 'restore' } | null>(null)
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
                    onClick={() => setAsking({ id: skill.id, action: 'restore' })}
                  >
                    Restore {skill.id}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="danger"
                  disabled={busy !== null || binding.status === 'revoked'}
                  onClick={() => setAsking({ id: skill.id, action: 'revoke' })}
                >
                  Revoke {skill.id}
                </button>
              )}
            </li>
          )
        })}
        {governedSkills.length === 0 && <li className="empty">No skills are selected by any agent.</li>}
      </ul>
      {asking && (
        <ConfirmDialog
          title={asking.action === 'revoke' ? `Revoke ${asking.id}?` : `Restore ${asking.id}?`}
          confirmLabel={asking.action === 'revoke' ? 'Revoke skill' : 'Restore skill'}
          danger={asking.action === 'revoke'}
          reason={{ label: 'Reason', minLength: 8 }}
          onClose={() => setAsking(null)}
          onConfirm={(reason) => {
            const { id, action } = asking
            setAsking(null)
            void guard(action === 'revoke' ? 'revoke-skill' : 'restore-skill', () =>
              action === 'revoke'
                ? api.revokeSkill(binding.id, id, reason)
                : api.restoreSkill(binding.id, id, reason),
            )
          }}
        >
          <p>
            {asking.action === 'revoke'
              ? 'The skill is denied to every agent here and the policy is republished at once.'
              : 'The skill can be selected again. Agents get it back when you select it and publish.'}
          </p>
        </ConfirmDialog>
      )}
    </section>
  )
}
