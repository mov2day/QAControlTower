import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import { AccessPanel } from '../components/AccessPanel'
import { AuditIntegrity } from '../components/AuditIntegrity'

type Handler = (init: RequestInit | undefined) => { status?: number; body: unknown }

/** Routes fetch by path; anything unlisted is a 404 so a missing stub fails loudly. */
function mockApi(routes: Record<string, Handler>) {
  const calls: { path: string; init?: RequestInit }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, '')
      calls.push({ path, init })
      const handler = routes[path.split('?')[0]]
      const { status = 200, body } = handler ? handler(init) : { status: 404, body: { error: 'no stub' } }
      return new Response(JSON.stringify(body), { status })
    }),
  )
  return calls
}

const emptyState = {
  bindings: [],
  runs: [],
  audit: [],
  settings: { repositoryRoots: [] },
  compilerVersion: 9,
}

beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('sign-in', () => {
  it('shows the sign-in screen when the API rejects the stored token', async () => {
    mockApi({ '/api/me': () => ({ status: 401, body: { error: 'Authentication required.' } }) })
    render(<App />)
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeDisabled()
  })

  it('rejects a bad token, keeps nothing stored, then accepts a good one', async () => {
    let accepted = false
    const calls = mockApi({
      '/api/me': (init) => {
        const header = (init?.headers as Record<string, string> | undefined)?.authorization
        if (header === 'Bearer good') {
          accepted = true
          return { body: { id: 'u', name: 'alice', role: 'owner' } }
        }
        return { status: 401, body: { error: 'Authentication required.' } }
      },
      '/api/state': () => ({ body: emptyState }),
      '/api/repositories': () => ({ body: [] }),
      '/api/audit/verify': () => ({ body: { ok: true, checked: 0, unchained: 0, problems: [] } }),
    })
    const user = userEvent.setup()
    render(<App />)

    await user.type(await screen.findByLabelText('API token'), 'bad')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('not accepted')
    expect(localStorage.getItem('ct.token')).toBeNull()

    await user.clear(screen.getByLabelText('API token'))
    await user.type(screen.getByLabelText('API token'), 'good')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText(/alice · owner/)).toBeInTheDocument()
    expect(accepted).toBe(true)
    expect(localStorage.getItem('ct.token')).toBe('good')
    expect(calls.some((c) => c.path === '/api/state')).toBe(true)
  })

  it('signs out and returns to the sign-in screen', async () => {
    localStorage.setItem('ct.token', 'good')
    mockApi({
      '/api/me': () => ({ body: { id: 'u', name: 'alice', role: 'viewer' } }),
      '/api/state': () => ({ body: emptyState }),
      '/api/repositories': () => ({ body: [] }),
      '/api/audit/verify': () => ({ body: { ok: true, checked: 0, unchained: 0, problems: [] } }),
    })
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByLabelText('API token')).toBeInTheDocument()
    expect(localStorage.getItem('ct.token')).toBeNull()
  })

  it('returns to sign-in with a notice when the token is revoked mid-session', async () => {
    localStorage.setItem('ct.token', 'good')
    let revoked = false
    mockApi({
      '/api/me': () =>
        revoked
          ? { status: 401, body: { error: 'Authentication required.' } }
          : { body: { id: 'u', name: 'alice', role: 'viewer' } },
      '/api/state': () =>
        revoked ? { status: 401, body: { error: 'Authentication required.' } } : { body: emptyState },
      '/api/repositories': () => ({ body: [] }),
      '/api/audit/verify': () => ({ body: { ok: true, checked: 0, unchained: 0, problems: [] } }),
    })
    render(<App />)
    await screen.findByText(/alice · viewer/)
    revoked = true
    await waitFor(() => expect(screen.getByText(/no longer valid/)).toBeInTheDocument(), { timeout: 4000 })
  })
})

describe('sign-in when the API cannot be reached', () => {
  it('explains what to check instead of the browser’s “Failed to fetch”', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    const user = userEvent.setup()
    render(<App />)
    await user.type(await screen.findByLabelText('API token'), 'ct_whatever')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Cannot reach the Control Tower API')
    expect(alert).toHaveTextContent('http://localhost:5173')
    expect(alert).toHaveTextContent('CT_ALLOWED_ORIGINS')
    expect(alert).not.toHaveTextContent('Failed to fetch')
  })
})

describe('AuditIntegrity', () => {
  const verify = (ok: boolean) => () => ({
    body: { ok, checked: 4, unchained: 0, problems: ok ? [] : ['evt_1: content does not match its hash'] },
  })

  it('reports an intact audit chain', async () => {
    mockApi({ '/api/audit/verify': verify(true) })
    render(<AuditIntegrity refreshKey={0} />)
    expect(await screen.findByRole('status')).toHaveTextContent('Log verified (4 events)')
  })

  it('flags a broken chain in plain words', async () => {
    mockApi({ '/api/audit/verify': verify(false) })
    render(<AuditIntegrity refreshKey={0} />)
    expect(await screen.findByRole('status')).toHaveTextContent('Log was altered: evt_1')
  })
})

describe('AccessPanel', () => {
  it('shows nothing to anyone but an admin', () => {
    mockApi({})
    const { container } = render(<AccessPanel me={{ id: 'u', name: 'bob', role: 'reviewer' }} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('lets an admin issue a token and shows it once', async () => {
    const tokens = [{ id: 'tok_1', name: 'admin', role: 'admin', createdAt: '' }]
    mockApi({
      '/api/tokens': (init) => {
        if (init?.method === 'POST') {
          const created = { id: 'tok_2', name: 'qa', role: 'viewer', createdAt: '', token: 'ct_secret_value' }
          tokens.push(created)
          return { status: 201, body: created }
        }
        return { body: tokens }
      },
    })
    const user = userEvent.setup()
    render(<AccessPanel me={{ id: 'a', name: 'root', role: 'admin' }} />)
    await user.type(await screen.findByLabelText('Token name'), 'qa')
    await user.click(screen.getByRole('button', { name: 'Issue token' }))
    expect(await screen.findByText('ct_secret_value')).toBeInTheDocument()
    expect(await screen.findByText('qa')).toBeInTheDocument()
    // The role picker explains what each role can do.
    expect(screen.getByText(/can look, not change/)).toBeInTheDocument()
  })
})
