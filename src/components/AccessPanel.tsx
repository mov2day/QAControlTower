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

const EXPIRY_CHOICES = [
  { days: 0, label: 'No expiry' },
  { days: 30, label: 'Expires in 30 days' },
  { days: 90, label: 'Expires in 90 days' },
  { days: 365, label: 'Expires in 1 year' },
]

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

/** When a token stops working and when it last signed in, in a few words. */
export function tokenLife(token: TokenInfo, now = Date.now()): { text: string; expired: boolean } {
  const expired = Boolean(token.expiresAt) && Date.parse(token.expiresAt!) <= now
  const expiry = !token.expiresAt
    ? 'no expiry'
    : expired
      ? `expired ${day(token.expiresAt)}`
      : `expires ${day(token.expiresAt)}`
  const used = token.lastUsedAt ? `last used ${day(token.lastUsedAt)}` : 'never used'
  return { text: `${expiry} · ${used}`, expired }
}

/** Admin-only: who can sign in, and as what. */
export function AccessPanel({ me }: { me: Principal }) {
  const [tokens, setTokens] = useState<TokenInfo[]>([])
  const [name, setName] = useState('')
  const [role, setRole] = useState<Role>('viewer')
  const [expiresInDays, setExpiresInDays] = useState(0)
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
        {tokens.map((token) => {
          const life = tokenLife(token)
          return (
            <li key={token.id} className={life.expired ? 'expired' : undefined}>
              <span>
                {token.name} <em>{token.role}</em> <small className="meta">{life.text}</small>
              </span>
              <button type="button" onClick={() => void run(() => api.revokeToken(token.id))}>
                Revoke
              </button>
            </li>
          )
        })}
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
        <select
          value={expiresInDays}
          onChange={(event) => setExpiresInDays(Number(event.target.value))}
          aria-label="Token expiry"
        >
          {EXPIRY_CHOICES.map((choice) => (
            <option key={choice.days} value={choice.days}>
              {choice.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={name.trim().length === 0}
          onClick={() =>
            void run(async () => {
              const result = await api.createToken(name.trim(), role, expiresInDays || undefined)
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
