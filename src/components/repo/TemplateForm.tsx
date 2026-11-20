import { useEffect, useState } from 'react'
import { api } from '../../api'
import type { GovernanceTemplate } from '../../types'
import { FolderPicker } from '../FolderPicker'

export type TemplateParams = GovernanceTemplate['defaults']

/** The templates the Tower offers, the one chosen, and its three values. */
export function useTemplateChoice() {
  const [templates, setTemplates] = useState<GovernanceTemplate[]>([])
  const [loaded, setLoaded] = useState(false)
  const [selected, setSelected] = useState('')
  const [params, setParams] = useState<TemplateParams>({ testPath: '', command: '', stagingHost: '' })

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
      .finally(() => setLoaded(true))
  }, [])

  const choose = (id: string) => {
    const next = templates.find((entry) => entry.id === id)
    setSelected(id)
    if (next) setParams(next.defaults)
  }

  return {
    templates,
    loaded,
    selected,
    template: templates.find((entry) => entry.id === selected) ?? null,
    choose,
    params,
    setParams,
  }
}

const EVERY_FIELD: GovernanceTemplate['fields'] = ['testPath', 'command', 'stagingHost']

/** The values a template needs. Everything else it sets can be changed afterwards. */
export function TemplateFields({
  bindingId,
  params,
  onChange,
  fields = EVERY_FIELD,
}: {
  bindingId: string
  params: TemplateParams
  onChange: (next: TemplateParams) => void
  /** The values this template asks for; the others are not shown. */
  fields?: GovernanceTemplate['fields']
}) {
  const [picking, setPicking] = useState(false)
  return (
    <div className="template-fields">
      {fields.includes('testPath') && (
        <div className="field">
          <label htmlFor="template-test-path">Generated tests may be written to</label>
          <div className="row">
            <input
              id="template-test-path"
              aria-label="Test folder"
              value={params.testPath}
              placeholder="tests/generated/**"
              onChange={(event) => onChange({ ...params, testPath: event.target.value })}
            />
            <button type="button" aria-expanded={picking} onClick={() => setPicking(!picking)}>
              Choose a folder
            </button>
          </div>
          <p className="hint">The only place the implementer can create or change files.</p>
          {picking && (
            <FolderPicker
              bindingId={bindingId}
              onClose={() => setPicking(false)}
              onPick={(pattern) => {
                onChange({ ...params, testPath: pattern })
                setPicking(false)
              }}
            />
          )}
        </div>
      )}
      {fields.includes('command') && (
        <div className="field">
          <label htmlFor="template-command">The one command the Executer may run</label>
          <input
            id="template-command"
            aria-label="Allowed command"
            value={params.command}
            placeholder="npx playwright test"
            onChange={(event) => onChange({ ...params, command: event.target.value })}
          />
          <p className="hint">A single plain command, without pipes or other shell operators.</p>
        </div>
      )}
      {fields.includes('stagingHost') && (
        <div className="field">
          <label htmlFor="template-host">The one host the web reader may fetch</label>
          <input
            id="template-host"
            aria-label="Staging host"
            value={params.stagingHost}
            placeholder="staging.example.test"
            onChange={(event) => onChange({ ...params, stagingHost: event.target.value })}
          />
          <p className="hint">A bare host name. Leave empty to give the agents no web access.</p>
        </div>
      )}
    </div>
  )
}
