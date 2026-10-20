import { NavLink, useNavigate } from 'react-router'
import { api } from '../api'
import type { Tower } from '../hooks/useTower'
import type { Repository } from '../types'

export function RepositoryList({ tower }: { tower: Tower }) {
  const navigate = useNavigate()
  const { state, repositories, guard } = tower

  const open = (repository: Repository) =>
    guard('open', async () => {
      const created = await api.createBinding(repository)
      navigate(`/bindings/${created.id}`)
    })

  return (
    <aside className="repositories">
      <h2>Repositories</h2>
      <ul>
        {repositories.map((repository) => {
          const bound = state.bindings.find((entry) => entry.repositoryPath === repository.path)
          return (
            <li key={repository.path}>
              {/* A bound repository is a real link, so it can be bookmarked and survives a reload. */}
              {bound ? (
                <NavLink
                  to={`/bindings/${bound.id}`}
                  role="button"
                  className={({ isActive }) => (isActive ? 'active' : '')}
                >
                  <span className="name">{repository.name}</span>
                  <span className={`badge ${bound.status}`}>
                    {bound.status === 'published' ? `v${bound.policyVersion}` : bound.status}
                  </span>
                </NavLink>
              ) : (
                <button type="button" onClick={() => open(repository)}>
                  <span className="name">{repository.name}</span>
                </button>
              )}
            </li>
          )
        })}
        {repositories.length === 0 && <li className="empty">No git repositories found.</li>}
      </ul>
    </aside>
  )
}
