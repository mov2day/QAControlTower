import { useState } from 'react'
import { api, AuthError, setToken } from '../api'
import type { Principal } from '../types'

export function SignIn({ onSignedIn, notice }: { onSignedIn: (me: Principal) => void; notice?: string }) {
  const [token, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    setBusy(true)
    setError(null)
    setToken(token.trim())
    try {
      onSignedIn(await api.me())
    } catch (caught) {
      setToken(null)
      setError(
        caught instanceof AuthError
          ? 'That token was not accepted.'
          : caught instanceof Error
            ? caught.message
            : 'Cannot reach the Control Tower API.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="signin-page">
      <header className="signin-brand">
        <span className="logo" aria-hidden="true">
          ✳
        </span>
        <h1>QA Control Tower</h1>
        <p>Sign in with an API token.</p>
      </header>
      <section className="panel signin">
        {notice && <div className="banner error">{notice}</div>}
        <p className="hint">
          The Tower prints an admin token to its console the first time it starts, or you can set{' '}
          <code>CT_API_TOKEN</code>. Admins can issue role-limited tokens from the Access panel.
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <label>
            API token
            <input
              type="password"
              value={token}
              autoComplete="off"
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          {error && (
            <div className="banner error" role="alert">
              {error}
            </div>
          )}
          <button type="submit" className="primary" disabled={busy || token.trim().length === 0}>
            Sign in
          </button>
        </form>
      </section>
    </div>
  )
}
