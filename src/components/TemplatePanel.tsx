import { useState } from 'react'
import { api } from '../api'
import type { Tower } from '../hooks/useTower'
import type { Binding } from '../types'
import { TemplateFields, useTemplateChoice } from './repo/TemplateForm'
import { ConfirmDialog } from './ui/ConfirmDialog'

/** Start from a known-good authority profile instead of configuring every agent by hand. */
export function TemplatePanel({ binding, tower }: { binding: Binding; tower: Tower }) {
  const { templates, template, selected, choose, params, setParams } = useTemplateChoice()
  const [confirming, setConfirming] = useState(false)
  if (!template || binding.status === 'revoked') return null

  return (
    <details className="panel template-panel">
      <summary>Apply a template</summary>
      {templates.length > 1 && (
        <label>
          Template
          <select aria-label="Template" value={selected} onChange={(event) => choose(event.target.value)}>
            {templates.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="hint">{template.description}</p>
      <p className="hint">
        Runs these stages: {template.stages.join(', ')}. Mounts the built-in QA skills (test design, failure
        triage, test review, non-functional checks) on the agents that use them
        {template.stack
          ? `, and the ${template.stack} skills: the authoring skill on research, planner, implementer, verifier and reviewer, and a trimmed execution skill on the executer.`
          : '.'}
      </p>
      <TemplateFields bindingId={binding.id} params={params} onChange={setParams} fields={template.fields} />
      <button type="button" onClick={() => setConfirming(true)}>
        Apply template
      </button>
      {confirming && (
        <ConfirmDialog
          title={`Apply "${template.name}"?`}
          confirmLabel="Replace with template"
          onClose={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false)
            void tower.guard('template', () => api.applyTemplate(binding.id, template.id, params))
          }}
        >
          <p>
            This replaces the authority of the implementer, executer and web reader, plus the enabled stages,
            budgets, review policy, offline mode and the built-in skills. Instructions are left as they are.
          </p>
          <p className="hint">Nothing is enforced until you publish.</p>
        </ConfirmDialog>
      )}
    </details>
  )
}
