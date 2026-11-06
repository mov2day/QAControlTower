import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Binding, SkillRef, StackDetection } from '../types'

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
  const [error, setError] = useState('')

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

  const copy = (skill: SkillRef) => {
    const fork = Boolean(skill.builtIn)
    const answer = window.prompt(
      fork
        ? `Fork ${skill.id}: new skill id (lowercase, hyphens)`
        : `Import ${skill.id} into the catalog. Keep the id or enter a new one:`,
      fork ? `${skill.id}-custom` : skill.id,
    )
    if (!answer) return
    const as = answer.trim()
    if (!SKILL_ID.test(as)) {
      setError('A skill id uses lowercase letters, digits and single hyphens.')
      return
    }
    setError('')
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
                Apply the matching template (Agents tab) to mount its built-in skills on the stage agents.
              </p>
            </li>
          ))}
        </ul>
      )}
      <p className="hint">
        Built-in skills are read-only. Fork one to customise it, or import a skill from your global skill
        folders. A copy is an ordinary catalog skill: select it on an agent and publish to use it.
      </p>
      {error && <p role="alert">{error}</p>}
      <ul className="skill-list">
        {copyable.map((skill) => (
          <li key={skill.id}>
            <span className="skill-id">{skill.id}</span>
            <span className="source">{skill.builtIn ? 'built-in' : skill.source}</span>
            <button
              type="button"
              disabled={busy !== null || binding.status === 'revoked'}
              onClick={() => copy(skill)}
            >
              {skill.builtIn ? `Fork ${skill.id}` : `Import ${skill.id}`}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
