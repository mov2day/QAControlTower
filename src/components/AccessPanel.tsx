import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { AuditVerification, Principal, Role, TokenInfo } from '../types'

const ROLES: Role[] = ['viewer', 'reviewer', 'owner', 'admin']

export function AccessPanel({ me }: { me: Principal }) {
  const [integrity, setIntegrity] = useState<AuditVerification | null>(null)
  const [tokens, setTokens] = useState<TokenInfo[]>([])
  const [name, setName] = useState('')
  const [role, setRole] = useState<Role>('viewer')
  const [created, setCreated] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const isAdmin = me.role === 'admin'

  const load = useCallback(async () => {
    try {
      setIntegrity(await api.auditVerify())
      if (isAdmin) setTokens(await api.tokens())
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Request failed.')
    }
  }, [isAdmin])

  useEffect(() => {
    void load()
  }, [load])

  const create = async () => {
    setError(null)
    try {
      const result = await api.createToken(name.trim(), role)
      setCreated(result.token)
      setName('')
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Request failed.')
    }
  }

  const revoke = async (id: string) => {
    setError(null)
    try {
      await api.revokeToken(id)
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Request failed.')
    }
  }

  return (
    <section className="access">
      <h2>Access</h2>
      <p className="hint">
        Signed in as <strong>{me.name}</strong> · role <strong>{me.role}</strong>
      </p>
      {integrity && (
        <p className={integrity.ok ? 'integrity ok' : 'integrity bad'} role="status">
          {integrity.ok
            ? `Audit chain intact (${integrity.checked} events checked)`
            : `Audit chain broken: ${integrity.problems[0]}`}
        </p>
      )}
      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      {isAdmin && (
        <>
          <ul className="tokens">
            {tokens.map((token) => (
              <li key={token.id}>
                <span>
                  {token.name} <em>{token.role}</em>
                </span>
                <button type="button" onClick={() => void revoke(token.id)}>
                  Revoke
                </button>
              </li>
            ))}
          </ul>
          <div className="token-form">
            <input
              placeholder="Token name"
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
            <button type="button" disabled={name.trim().length === 0} onClick={() => void create()}>
              Issue token
            </button>
          </div>
          {created && (
            <div className="banner">
              Copy this token now; it is not shown again: <code>{created}</code>
            </div>
          )}
        </>
      )}
    </section>
  )
}
