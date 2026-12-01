import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { api } from '../api'
import type { Tower } from '../hooks/useTower'
import { repoPath, repoStatus } from '../lib/readiness'
import { RUNTIME_NAMES } from '../lib/runtimes'
import type { Repository, RuntimeId } from '../types'
import { GovernDialog } from './runtime/GovernDialog'
import { Icon } from './ui/Icon'

/** Every repository the Tower can see: governed ones with their policy state, the rest ready to be governed. */
export function RepositoriesPage({ tower }: { tower: Tower }) {
  const navigate = useNavigate()
  const { state, repositories, repositoriesLoaded, opening } = tower
  const [choosing, setChoosing] = useState<Repository | null>(null)
  const [query, setQuery] = useState('')
  const [learned, setLearned] = useState<
    Record<string, Record<'proposed' | 'approved' | 'rejected', number>>
  >({})
  // Memory needs the SQLite store; where it is missing the column is simply left out.
  useEffect(() => {
    void api
      .memorySummary()
      .then(setLearned)
      .catch(() => setLearned({}))
  }, [state.bindings.length])

  const needle = query.trim().toLowerCase()
  const governed = state.bindings.filter(
    (binding) =>
      binding.status !== 'revoked' && (!needle || binding.repositoryName.toLowerCase().includes(needle)),
  )
  const available = repositories.filter(
    (repository) =>
      !state.bindings.some((binding) => binding.repositoryPath === repository.path) &&
      (!needle || repository.name.toLowerCase().includes(needle)),
  )

  const open = async (repository: Repository, runtime: RuntimeId) => {
    setChoosing(null)
    const created = await tower.openRepository(repository, runtime)
    if (created) navigate(repoPath.setup(created.id))
  }

  return (
    <section className="repositories-page" aria-label="Repositories">
      {choosing && (
        <GovernDialog
          repository={choosing}
          onClose={() => setChoosing(null)}
          onConfirm={(runtime) => void open(choosing, runtime)}
        />
      )}
      <header className="page-head">
        <h2>Repositories</h2>
        <p className="meta">Governed repositories and the ones you can bring under governance.</p>
      </header>
      <div className="toolbar">
        <label className="field">
          <Icon name="search" />
          <input
            type="search"
            placeholder="Filter repositories…"
            aria-label="Filter repositories"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      <div className="repo-columns">
        <section className="panel" aria-labelledby="governed-heading">
          <div className="panel-head">
            <div>
              <h3 id="governed-heading">Governed repositories</h3>
              <p>Policy and enforcement status at a glance.</p>
            </div>
            <span className="badge neutral">{governed.length} governed</span>
          </div>
          {governed.length === 0 ? (
            <p className="hint">
              {repositoriesLoaded
                ? 'No repository is governed yet. Choose one to start.'
                : 'Looking for repositories…'}
            </p>
          ) : (
            <ul className="row-list">
              {governed.map((binding) => (
                <li key={binding.id} className={`tone-${repoStatus(binding).tone}`}>
                  <Link to={`/bindings/${binding.id}`}>
                    <span>
                      <b>{binding.repositoryName}</b>
                      <small>
                        {binding.repositoryPath} · {RUNTIME_NAMES[binding.runtime ?? 'opencode']}
                        {learned[binding.id]
                          ? ` · memory ${learned[binding.id].approved} approved, ${learned[binding.id].proposed} to review`
                          : ''}
                      </small>
                    </span>
                    <span className={`status-pill ${repoStatus(binding).tone}`}>
                      <span className="dot" aria-hidden="true" />
                      {repoStatus(binding).label}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="panel" aria-labelledby="bring-heading">
          <div className="panel-head">
            <div>
              <h3 id="bring-heading">Bring a repository under governance</h3>
              <p>Pick a runtime; nothing is created until you confirm.</p>
            </div>
          </div>
          {!repositoriesLoaded ? (
            <p className="hint">Looking for repositories…</p>
          ) : available.length === 0 ? (
            <p className="hint">
              {repositories.length === 0
                ? 'No git repositories found. Start the Tower with CT_REPOSITORY_ROOTS pointing at your clones.'
                : 'Every repository the Tower can see is governed.'}
            </p>
          ) : (
            <ul className="row-list">
              {available.map((repository) => (
                <li key={repository.path}>
                  <button
                    type="button"
                    onClick={() => setChoosing(repository)}
                    disabled={Boolean(opening)}
                    title="Choose how to govern this repository"
                  >
                    <span>
                      <b>{repository.name}</b>
                      <small>{repository.path}</small>
                    </span>
                    <span className="badge neutral">Govern…</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </section>
  )
}
