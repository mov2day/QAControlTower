import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Baseline, Binding } from '../types'
import { FolderPicker } from './FolderPicker'

type Key = keyof Baseline

const LISTS: { key: Key; label: string; hint: string; placeholder: string; picker: boolean }[] = [
  {
    key: 'denyRead',
    label: 'Never readable',
    hint: 'No agent here can read these, whatever its own rules say.',
    placeholder: 'e.g. **/customer-data/**',
    picker: true,
  },
  {
    key: 'denyEdit',
    label: 'Never editable',
    hint: 'No agent here can change these.',
    placeholder: 'e.g. migrations/**',
    picker: true,
  },
  {
    key: 'denyCommands',
    label: 'Never runnable',
    hint: 'Commands no agent here may run.',
    placeholder: 'e.g. npm publish*',
    picker: false,
  },
]

function DenyList({
  binding,
  spec,
  items,
  onChange,
}: {
  binding: Binding
  spec: (typeof LISTS)[number]
  items: string[]
  onChange: (next: string[]) => void
}) {
  const [draft, setDraft] = useState('')
  const [picking, setPicking] = useState(false)
  const [counts, setCounts] = useState<Record<string, { matches: number | null }>>({})
  const signature = items.join('\n')

  useEffect(() => {
    if (!spec.picker || items.length === 0) return
    let live = true
    void api
      .patternCounts(binding.id, items)
      .then((next) => live && setCounts(next))
      .catch(() => undefined)
    return () => {
      live = false
    }
    // items is represented by its signature
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [binding.id, signature, spec.picker])

  const add = (pattern: string) => {
    const value = pattern.trim()
    if (!value || items.includes(value)) return false
    onChange([...items, value])
    return true
  }

  return (
    <div className="field baseline-list">
      <label>{spec.label}</label>
      <p className="hint">{spec.hint}</p>
      <ul className="rule-rows">
        {items.map((pattern) => (
          <li key={pattern} className="rule-row deny">
            <span className="effect deny">Deny</span>
            <code className="pattern">{pattern}</code>
            {counts[pattern]?.matches != null && (
              <span className={`matches${counts[pattern].matches === 0 ? ' none' : ''}`}>
                {counts[pattern].matches === 0 ? 'no files yet' : `${counts[pattern].matches} files`}
              </span>
            )}
            <button
              type="button"
              aria-label={`Remove ${pattern}`}
              onClick={() => onChange(items.filter((item) => item !== pattern))}
            >
              ×
            </button>
          </li>
        ))}
        {items.length === 0 && <li className="empty">None.</li>}
      </ul>
      <div className="row rule-add">
        <input
          aria-label={`Add to ${spec.label.toLowerCase()}`}
          value={draft}
          placeholder={spec.placeholder}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && add(draft)) setDraft('')
          }}
        />
        <button
          type="button"
          onClick={() => {
            if (add(draft)) setDraft('')
          }}
        >
          Add
        </button>
        {spec.picker && (
          <button type="button" onClick={() => setPicking(!picking)} aria-expanded={picking}>
            Choose from the repository
          </button>
        )}
      </div>
      {picking && (
        <FolderPicker
          bindingId={binding.id}
          onClose={() => setPicking(false)}
          onPick={(pattern) => {
            if (add(pattern)) setPicking(false)
          }}
        />
      )}
    </div>
  )
}

/** Rules every agent of this repository obeys, so they are written once instead of eight times. */
export function BaselinePanel({
  binding,
  patch,
}: {
  binding: Binding
  patch: (changes: Partial<Binding>) => unknown
}) {
  const baseline: Baseline = binding.baseline ?? { denyRead: [], denyEdit: [], denyCommands: [] }
  return (
    <section className="panel baseline">
      <h3>Rules for every agent in this repository</h3>
      <p className="hint">
        Deny rules only: they sit above each agent's own rules and below the organisation policy. Use them for
        what nothing here should ever touch.
      </p>
      {LISTS.map((spec) => (
        <DenyList
          key={spec.key}
          binding={binding}
          spec={spec}
          items={baseline[spec.key]}
          onChange={(next) => patch({ baseline: { ...baseline, [spec.key]: next } })}
        />
      ))}
    </section>
  )
}

/** Where an approved test command may write. Separate from what agents may edit: this is about the command's own files. */
export function OutputFoldersPanel({
  binding,
  patch,
}: {
  binding: Binding
  patch: (changes: Partial<Binding>) => unknown
}) {
  const folders = binding.commandOutputFolders ?? []
  const [draft, setDraft] = useState('')
  const add = () => {
    const value = draft.trim().replace(/\/+$/, '')
    if (!value || folders.includes(value)) return
    patch({ commandOutputFolders: [...folders, value] })
    setDraft('')
  }
  return (
    <section className="panel output-folders">
      <h3>Where test commands may write</h3>
      <p className="hint">
        Agents' own edit rules do not cover what a test command writes. List the folders it may use for reports,
        traces and screenshots, and a command run through Claude Code can no longer change application source.
        {folders.length === 0 && ' With none listed, a command may write anywhere in the repository.'} Codex
        and OpenCode confine commands by their own sandbox settings.
      </p>
      <ul className="rule-rows">
        {folders.map((folder) => (
          <li key={folder} className="rule-row">
            <code className="pattern">{folder}</code>
            <button
              type="button"
              aria-label={`Remove ${folder}`}
              onClick={() => {
                patch({ commandOutputFolders: folders.filter((item) => item !== folder) })
              }}
            >
              ×
            </button>
          </li>
        ))}
        {folders.length === 0 && <li className="empty">Whole repository.</li>}
      </ul>
      <div className="row rule-add">
        <input
          aria-label="Add a folder for test command output"
          value={draft}
          placeholder="e.g. test-results"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') add()
          }}
        />
        <button type="button" onClick={add}>
          Add
        </button>
      </div>
    </section>
  )
}
