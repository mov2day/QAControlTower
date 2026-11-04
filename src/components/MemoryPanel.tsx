import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { RepoMemoryEntry } from '../types'

interface Props {
  bindingId: string
  guard: (label: string, action: () => Promise<unknown>) => Promise<void>
}

/** Facts learned from this repository's runs. Only approved entries are shown to agents, as hints. */
export function MemoryPanel({ bindingId, guard }: Props) {
  const [entries, setEntries] = useState<RepoMemoryEntry[] | null>(null)
  const [note, setNote] = useState('')
  const load = useCallback(
    () =>
      api
        .repoMemory(bindingId)
        .then((next) => setEntries(next.entries))
        .catch(() => setEntries(null)),
    [bindingId],
  )
  useEffect(() => {
    void load()
  }, [load])

  if (entries === null) return null
  const act = (label: string, action: () => Promise<unknown>) => guard(label, action).then(load)

  return (
    <section className="panel" aria-label="Repo memory">
      <h3>Repo memory</h3>
      <p className="hint">
        Learned from runs, proposed for review. Approved entries are sent to agents as hints; they never override policy.
      </p>
      <p>
        <button
          type="button"
          onClick={() =>
            act('scan', async () => {
              const result = await api.seedMemory(bindingId)
              setNote(`Scanned: ${result.found} found, ${result.proposed} new for review.`)
            })
          }
        >
          Scan repository
        </button>{' '}
        <button
          type="button"
          onClick={() =>
            act('write', async () => {
              const result = await api.syncMemory(bindingId)
              setNote(
                `${result.file}: ${result.entries} approved entr${result.entries === 1 ? 'y' : 'ies'}, ${result.changed ? 'updated' : 'already current'}.`,
              )
            })
          }
        >
          Write approved to repo file
        </button>{' '}
        <span className="hint" role="status">
          {note}
        </span>
      </p>
      {entries.length === 0 && <p className="hint">Nothing learned yet. Entries appear after Execute stages and test imports.</p>}
      <ul>
        {entries.map((entry) => (
          <li key={entry.id}>
            <span className={`badge ${entry.status}`}>{entry.status}</span> <strong>{entry.kind.replace('_', ' ')}</strong>:{' '}
            {entry.content}{' '}
            {entry.status !== 'approved' && (
              <button type="button" onClick={() => act('approve', () => api.decideMemory(bindingId, entry.id, 'approve'))}>
                Approve
              </button>
            )}{' '}
            {entry.status === 'proposed' && (
              <button type="button" onClick={() => act('reject', () => api.decideMemory(bindingId, entry.id, 'reject'))}>
                Reject
              </button>
            )}{' '}
            <button type="button" onClick={() => act('delete', () => api.deleteMemory(bindingId, entry.id))}>
              Delete
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
