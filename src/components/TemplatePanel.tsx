import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Tower } from '../hooks/useTower'
import type { Binding, GovernanceTemplate } from '../types'

/** Start from a known-good authority profile instead of configuring every agent by hand. */
export function TemplatePanel({ binding, tower }: { binding: Binding; tower: Tower }) {
  const [templates, setTemplates] = useState<GovernanceTemplate[]>([])
  const [selected, setSelected] = useState('')
  const [params, setParams] = useState({ testPath: '', command: '', stagingHost: '' })

  useEffect(() => {
    void api
      .templates()
      .then((list) => {
        setTemplates(list)
        if (list[0]) {
          setSelected(list[0].id)
          setParams(list[0].defaults)
        }
      })
      .catch(() => undefined)
  }, [])

  const template = templates.find((entry) => entry.id === selected)
  if (!template || binding.status === 'revoked') return null

  return (
    <details className="panel template-panel">
      <summary>Start from a template</summary>
      <p className="hint">{template.description}</p>
      <label>
        Generated tests may be written to
        <input
          aria-label="Test folder"
          value={params.testPath}
          onChange={(event) => setParams({ ...params, testPath: event.target.value })}
        />
      </label>
      <label>
        The one command the Executer may run
        <input
          aria-label="Allowed command"
          value={params.command}
          onChange={(event) => setParams({ ...params, command: event.target.value })}
        />
      </label>
      <label>
        The one host the web reader may fetch (empty for none)
        <input
          aria-label="Staging host"
          value={params.stagingHost}
          onChange={(event) => setParams({ ...params, stagingHost: event.target.value })}
        />
      </label>
      <button
        type="button"
        onClick={() => {
          if (
            !window.confirm(
              'This replaces the authority of the implementer, executer and web reader, plus budgets, review policy and offline mode.',
            )
          )
            return
          void tower.guard('template', () => api.applyTemplate(binding.id, template.id, params))
        }}
      >
        Apply template
      </button>
    </details>
  )
}
