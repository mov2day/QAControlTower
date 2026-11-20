import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Binding, SkillRef, StackDetection } from '../types'
import { ConfirmDialog } from './ui/ConfirmDialog'

interface Props {
  binding: Binding
  skills: SkillRef[]
  busy: string | null
  guard: (label: string, action: () => Promise<unknown>) => Promise<void>
}

const SKILL_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** Detected test stacks, and importing a global skill or forking a built-in one into the catalog. */
export function SkillCatalogPanel({ binding, skills, busy, guard }: Props) {
  const [stacks, setStacks] = useState<StackDetection[]>([])
  // The skill being forked or imported while the person names the copy.
  const [copying, setCopying] = useState<SkillRef | null>(null)

  useEffect(() => {
    void api
      .stacks(binding.repositoryPath)
      .then(setStacks)
      .catch(() => setStacks([]))
  }, [binding.repositoryPath])

  // Repository skills are already usable there; everything else can be copied into the catalog.
  const copyable = skills.filter(
    (skill) => skill.builtIn || (skill.external && skill.source !== 'tower-catalog'),
  )

  const copy = (skill: SkillRef, as: string) => {
    const fork = Boolean(skill.builtIn)
    void guard('import-skill', () =>
      api.importSkill(skill.id, binding.repositoryPath, as === skill.id && !fork ? undefined : as),
    )
  }

  return (
    <section className="panel skill-catalog">
      <h3>Test stacks and skill catalog</h3>
      {stacks.length === 0 ? (
        <p className="hint">No Playwright, Karate or mobile test setup was detected in this repository.</p>
      ) : (
        <ul className="stack-list">
          {stacks.map((entry) => (
            <li key={entry.stack}>
              <strong>{entry.label}</strong> <span className="meta">found: {entry.evidence.join(', ')}</span>
              <p className="hint">
                Apply the matching template (under Agents) to mount its built-in skills on the stage agents.
              </p>
            </li>
          ))}
        </ul>
      )}
      <p className="hint">
        Built-in skills are read-only. Fork one to customise it, or import a skill from your global skill
        folders. A copy is an ordinary catalog skill: select it on an agent and publish to use it.
      </p>
      <ul className="skill-list">
        {copyable.map((skill) => (
          <li key={skill.id}>
            <span className="skill-id">{skill.id}</span>
            <span className="source">{skill.builtIn ? 'built-in' : skill.source}</span>
            <button
              type="button"
              disabled={busy !== null || binding.status === 'revoked'}
              onClick={() => setCopying(skill)}
            >
              {skill.builtIn ? `Fork ${skill.id}` : `Import ${skill.id}`}
            </button>
          </li>
        ))}
      </ul>
      {copying && (
        <ConfirmDialog
          title={copying.builtIn ? `Fork ${copying.id}` : `Import ${copying.id}`}
          confirmLabel={copying.builtIn ? 'Fork skill' : 'Import skill'}
          value={{
            label: 'Skill id in the catalog',
            initial: copying.builtIn ? `${copying.id}-custom` : copying.id,
            hint: 'Lowercase letters, digits and single hyphens.',
            problem: (id) =>
              SKILL_ID.test(id) ? null : 'A skill id uses lowercase letters, digits and single hyphens.',
          }}
          onClose={() => setCopying(null)}
          onConfirm={(id) => {
            const skill = copying
            setCopying(null)
            copy(skill, id)
          }}
        >
          <p>
            {copying.builtIn
              ? 'Built-in skills are read-only. The fork is an ordinary catalog skill you can edit.'
              : 'The skill is copied from your global skill folders into the catalog.'}
          </p>
        </ConfirmDialog>
      )}
    </section>
  )
}
