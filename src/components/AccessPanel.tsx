import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { Principal, Role, TokenInfo } from '../types'

const ROLES: Role[] = ['viewer', 'reviewer', 'owner', 'admin']

const ROLE_HELP: Record<Role, string> = {
  viewer: 'can look, not change',
  reviewer: 'can approve gates and instruction changes',
  owner: 'can edit, publish, revoke and start runs',
  admin: 'can also manage people, notifications and emergency deny',
}

/** Admin-only: who can sign in, and as what. */
export function AccessPanel({ me }: { me: Principal }) {
  const [tokens, setTokens] = useState<TokenInfo[]>([])
  const [name, setName] = useState('')
  const [role, setRole] = useState<Role>('viewer')
  const [created, setCreated] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const isAdmin = me.role === 'admin'

  const load = useCallback(async () => {
    if (!isAdmin) return
    try {
      setTokens(await api.tokens())
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Request failed.')
    }
  }, [isAdmin])

  useEffect(() => {
    void load()
  }, [load])

  if (!isAdmin) return null

  const run = async (action: () => Promise<unknown>) => {
    setError(null)
    try {
      await action()
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Request failed.')
    }
  }

  return (
    <section className="access">
      <h3>People and tokens</h3>
      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      <ul className="tokens">
        {tokens.map((token) => (
          <li key={token.id}>
            <span>
              {token.name} <em>{token.role}</em>
            </span>
            <button type="button" onClick={() => void run(() => api.revokeToken(token.id))}>
              Revoke
            </button>
          </li>
        ))}
      </ul>
      <div className="token-form">
        <input
          placeholder="Who is it for?"
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-label="Token name"
        />
        <select
          value={role}
          onChange={(event) => setRole(event.target.value as Role)}
          aria-label="Token role"
        >
          {ROLES.map((entry) => (
            <option key={entry}>{entry}</option>
          ))}
        </select>
        <button
          type="button"
          disabled={name.trim().length === 0}
          onClick={() =>
            void run(async () => {
              const result = await api.createToken(name.trim(), role)
              setCreated(result.token)
              setName('')
            })
          }
        >
          Issue token
        </button>
      </div>
      <p className="hint">
        A {role} {ROLE_HELP[role]}.
      </p>
      {created && (
        <div className="banner">
          Copy this token now. It is not shown again: <code>{created}</code>
        </div>
      )}
    </section>
  )
}
