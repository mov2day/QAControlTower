import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Tower } from '../hooks/useTower'
import type { OrgPolicy, Principal } from '../types'

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

const FIELDS: {
  key: 'denyRead' | 'denyEdit' | 'denyCommands' | 'allowedHosts'
  label: string
  hint: string
}[] = [
  { key: 'denyRead', label: 'Never readable', hint: 'Path patterns, one per line, e.g. **/customer-data/**' },
  { key: 'denyEdit', label: 'Never editable', hint: 'Path patterns, e.g. infra/**' },
  { key: 'denyCommands', label: 'Never runnable', hint: 'Shell command patterns, e.g. git push*' },
  {
    key: 'allowedHosts',
    label: 'Allowed network hosts',
    hint: 'Empty means unrestricted. e.g. staging.example.test, *.docs.example.com',
  },
]

/** Organisation hard policy: narrows every repository's authority and can never be widened by one. */
export function OrgPolicyPanel({ me, tower }: { me: Principal; tower: Tower }) {
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [saved, setSaved] = useState<OrgPolicy | null>(null)
  const editable = me.role === 'admin'
  const hash = tower.state.settings.orgPolicyHash

  useEffect(() => {
    void api
      .orgPolicy()
      .then((policy) => {
        setSaved(policy)
        setDraft(Object.fromEntries(FIELDS.map((field) => [field.key, policy[field.key].join('\n')])))
      })
      .catch(() => undefined)
  }, [hash])

  const dirty =
    saved !== null &&
    FIELDS.some((field) => lines(draft[field.key] ?? '').join('\n') !== saved[field.key].join('\n'))

  return (
    <details className="org-policy" open>
      <summary>Organisation policy{hash ? ' (in force)' : ''}</summary>
      <p className="hint">
        Applied to every repository when it is published. A repository can narrow this further but never widen
        it.
      </p>
      {FIELDS.map((field) => (
        <label key={field.key}>
          {field.label}
          <textarea
            rows={3}
            aria-label={field.label}
            placeholder={field.hint}
            readOnly={!editable}
            value={draft[field.key] ?? ''}
            onChange={(event) => setDraft({ ...draft, [field.key]: event.target.value })}
          />
        </label>
      ))}
      {editable ? (
        <button
          type="button"
          disabled={!dirty}
          onClick={() =>
            tower.guard('org-policy', async () => {
              const next = await api.saveOrgPolicy({
                denyRead: lines(draft.denyRead ?? ''),
                denyEdit: lines(draft.denyEdit ?? ''),
                denyCommands: lines(draft.denyCommands ?? ''),
                allowedHosts: lines(draft.allowedHosts ?? ''),
              })
              setSaved(next)
            })
          }
        >
          Save organisation policy
        </button>
      ) : (
        <p className="hint">Only an admin can change it.</p>
      )}
    </details>
  )
}
