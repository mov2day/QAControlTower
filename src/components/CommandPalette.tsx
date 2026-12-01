import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import type { Binding, Run } from '../types'
import { Icon } from './ui/Icon'

interface Item {
  group: 'Pages' | 'Repositories' | 'Runs'
  label: string
  hint: string
  to: string
}

const PAGES: Item[] = [
  { group: 'Pages', label: 'Overview', hint: 'page', to: '/' },
  { group: 'Pages', label: 'Repositories', hint: 'page', to: '/repositories' },
  { group: 'Pages', label: 'Runs', hint: 'page', to: '/runs' },
  { group: 'Pages', label: 'Audit', hint: 'page', to: '/audit' },
  { group: 'Pages', label: 'Admin', hint: 'page', to: '/admin' },
]

/** Jump to a page, a governed repository or a recent run from the keyboard (Ctrl/⌘ K). */
export function CommandPalette({
  open,
  onClose,
  bindings,
  runs,
}: {
  open: boolean
  onClose: () => void
  bindings: Binding[]
  runs: Run[]
}) {
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setQuery('')
    setIndex(0)
    input.current?.focus()
  }, [open])

  const items = useMemo(() => {
    const repos: Item[] = bindings
      .filter((binding) => binding.status !== 'revoked')
      .map((binding) => ({
        group: 'Repositories',
        label: binding.repositoryName,
        hint: binding.status,
        to: `/bindings/${binding.id}`,
      }))
    const recent: Item[] = [...runs]
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
      .slice(0, 12)
      .map((run) => ({
        group: 'Runs',
        label: run.task,
        hint: `${run.repositoryName} · ${run.status.replace(/_/g, ' ')}`,
        to: `/runs/${run.id}`,
      }))
    const needle = query.trim().toLowerCase()
    return [...PAGES, ...repos, ...recent].filter(
      (item) => !needle || `${item.label} ${item.hint}`.toLowerCase().includes(needle),
    )
  }, [bindings, runs, query])

  if (!open) return null
  const active = Math.min(index, Math.max(0, items.length - 1))

  const go = (item: Item | undefined) => {
    if (!item) return
    onClose()
    navigate(item.to)
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setIndex(Math.min(active + 1, items.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setIndex(Math.max(active - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      go(items[active])
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    }
  }

  let lastGroup = ''
  return (
    <>
      <button type="button" className="palette-scrim" aria-label="Close" tabIndex={-1} onClick={onClose} />
      <div className="palette" role="dialog" aria-modal="true" aria-label="Jump to">
        <div className="palette-input">
          <Icon name="search" />
          <input
            ref={input}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={items.length ? `palette-${active}` : undefined}
            aria-label="Jump to a page, repository or run"
            placeholder="Jump to a page, repository or run…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setIndex(0)
            }}
            onKeyDown={onKeyDown}
          />
          <kbd>esc</kbd>
        </div>
        <ul id="palette-list" role="listbox" aria-label="Results">
          {items.length === 0 && <li className="palette-empty">Nothing matches "{query}".</li>}
          {items.map((item, position) => {
            const heading = item.group !== lastGroup ? item.group : null
            lastGroup = item.group
            return (
              <li key={`${item.group}-${item.to}`} role="presentation">
                {heading && <p className="palette-group">{heading}</p>}
                <div
                  id={`palette-${position}`}
                  role="option"
                  aria-selected={position === active}
                  className={position === active ? 'palette-item on' : 'palette-item'}
                  onMouseMove={() => setIndex(position)}
                  onClick={() => go(item)}
                >
                  <span>{item.label}</span>
                  <small>{item.hint}</small>
                </div>
              </li>
            )
          })}
        </ul>
      </div>
    </>
  )
}
