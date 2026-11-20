import { useMemo, useState } from 'react'
import { NavLink, useNavigate } from 'react-router'
import type { Tower } from '../hooks/useTower'
import { hasUnpublishedChanges, repoPath } from '../lib/readiness'
import type { Repository, RuntimeId } from '../types'
import { GovernDialog } from './runtime/GovernDialog'

const ORDER: Record<string, number> = { published: 0, draft: 1, revoked: 2 }

export function RepositoryList({ tower }: { tower: Tower }) {
  const navigate = useNavigate()
  const { state, repositories, repositoriesLoaded, opening } = tower
  const [query, setQuery] = useState('')
  // Nothing is created until the person has chosen a runtime and confirmed.
  const [choosing, setChoosing] = useState<Repository | null>(null)

  const open = async (repository: Repository, runtime: RuntimeId) => {
    setChoosing(null)
    const created = await tower.openRepository(repository, runtime)
    if (created) navigate(repoPath.setup(created.id))
  }

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return repositories
      .filter((repository) => !needle || repository.name.toLowerCase().includes(needle))
      .map((repository) => ({
        repository,
        bound: state.bindings.find((entry) => entry.repositoryPath === repository.path),
      }))
      .sort(
        (a, b) =>
          (a.bound ? ORDER[a.bound.status] : 3) - (b.bound ? ORDER[b.bound.status] : 3) ||
          a.repository.name.localeCompare(b.repository.name),
      )
  }, [repositories, state.bindings, query])

  const governed = rows.filter((row) => row.bound)
  const others = rows.filter((row) => !row.bound)

  const item = ({ repository, bound }: (typeof rows)[number]) => (
    <li key={repository.path}>
      {/* A governed repository is a real link, so it can be bookmarked and survives a reload. */}
      {bound ? (
        <NavLink
          to={`/bindings/${bound.id}`}
          role="button"
          className={({ isActive }) => (isActive ? 'active' : '')}
        >
          <span className={`dot ${bound.status}`} aria-hidden="true" />
          <span className="name">{repository.name}</span>
          {hasUnpublishedChanges(bound) ? (
            <span className="badge warn" title="Saved changes are not enforced yet">
              v{bound.policyVersion}
              <span className="sr-only">, </span> edited
            </span>
          ) : (
            <span className={`badge ${bound.status}`}>
              {bound.status === 'published' ? `v${bound.policyVersion}` : bound.status}
            </span>
          )}
        </NavLink>
      ) : (
        <button
          type="button"
          onClick={() => setChoosing(repository)}
          disabled={Boolean(opening)}
          aria-busy={opening?.path === repository.path}
          className={opening?.path === repository.path ? 'opening' : ''}
          title="Choose how to govern this repository"
        >
          <span className="dot none" aria-hidden="true" />
          <span className="name">{repository.name}</span>
          {opening?.path === repository.path && <span className="pending-label">Setting up…</span>}
        </button>
      )}
    </li>
  )

  return (
    <section className="repositories" aria-labelledby="repositories-heading">
      {choosing && (
        <GovernDialog
          repository={choosing}
          onClose={() => setChoosing(null)}
          onConfirm={(runtime) => void open(choosing, runtime)}
        />
      )}
      <h2 id="repositories-heading" className="sr-only">
        Repositories
      </h2>
      <input
        type="search"
        aria-label="Find a repository"
        placeholder="Find a repository"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {governed.length > 0 && (
        <>
          <h3>Governed</h3>
          <ul>{governed.map(item)}</ul>
        </>
      )}
      {others.length > 0 && (
        <>
          <h3>Not governed yet</h3>
          <ul>{others.map(item)}</ul>
        </>
      )}
      {!repositoriesLoaded && <p className="hint">Looking for repositories…</p>}
      {repositoriesLoaded && rows.length === 0 && (
        <p className="empty">
          {repositories.length === 0
            ? 'No git repositories found. Start the Tower with CT_REPOSITORY_ROOTS pointing at your clones.'
            : `Nothing matches "${query}".`}
        </p>
      )}
    </section>
  )
}
