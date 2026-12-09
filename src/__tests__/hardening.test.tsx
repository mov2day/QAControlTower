import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccessPanel, tokenLife } from '../components/AccessPanel'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { RunTimeline } from '../components/RunTimeline'
import type { Run, StageRun } from '../types'

type Handler = (init: RequestInit | undefined) => { status?: number; body: unknown }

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

beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ErrorBoundary', () => {
  const Broken = ({ fail }: { fail: boolean }) => {
    if (fail) throw new Error('cannot read stages')
    return <p>the page</p>
  }

  it('shows what went wrong instead of a blank screen, and recovers on another route', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { rerender } = render(
      <ErrorBoundary resetKey="/runs">
        <Broken fail />
      </ErrorBoundary>,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('This page could not be shown')
    expect(screen.getByText('cannot read stages')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeInTheDocument()

    rerender(
      <ErrorBoundary resetKey="/audit">
        <Broken fail={false} />
      </ErrorBoundary>,
    )
    expect(screen.getByText('the page')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('RunTimeline stage output', () => {
  const stage = (overrides: Partial<StageRun>): StageRun => ({
    stage: 'plan',
    agentId: 'planner',
    status: 'awaiting_review',
    sessionId: 'ses_1',
    startedAt: null,
    endedAt: null,
    output: '',
    diff: '',
    denials: [],
    commands: [],
    flags: [],
    review: null,
    error: null,
    ...overrides,
  })
  const run = (stages: StageRun[]) =>
    ({
      id: 'run_1',
      task: 'Plan the checkout tests',
      repositoryName: 'shop',
      policyVersion: 3,
      status: 'awaiting_review',
      stages,
      repairs: [],
      escalation: null,
    }) as unknown as Run

  const show = (value: Run) =>
    render(
      <MemoryRouter>
        <RunTimeline run={value} onReview={() => undefined} onCancel={() => undefined} />
      </MemoryRouter>,
    )

  const open = (label: string) => {
    const details = screen.getByText(label).closest('details')!
    details.open = true
    fireEvent(details, new Event('toggle'))
  }

  it('fetches output the polled state left out when it is first opened, once', async () => {
    const calls = mockApi({
      '/api/runs/run_1': () => ({
        body: { run: run([stage({ output: 'Step 1: cover the cart', diff: '+ cart.spec.ts' })]) },
      }),
    })
    show(run([stage({ omitted: { output: 22, diff: 14 } })]))
    expect(calls).toHaveLength(0)

    open('Output')
    expect(await screen.findByText('Step 1: cover the cart')).toBeInTheDocument()
    open('Diff')
    expect(screen.getByText('+ cart.spec.ts')).toBeInTheDocument()
    expect(calls.filter((call) => call.path === '/api/runs/run_1')).toHaveLength(1)
  })

  it('shows output it was given without asking again, and offers nothing for an empty stage', () => {
    const calls = mockApi({})
    show(run([stage({ output: 'already here' }), stage({ stage: 'verify', status: 'pending' })]))
    open('Output')
    expect(screen.getByText('already here')).toBeInTheDocument()
    expect(screen.getAllByText('Output')).toHaveLength(1)
    expect(screen.queryByText('Diff')).not.toBeInTheDocument()
    expect(calls).toHaveLength(0)
  })

  it('says so when the output cannot be loaded', async () => {
    mockApi({ '/api/runs/run_1': () => ({ status: 404, body: { error: 'Run not found.' } }) })
    show(run([stage({ omitted: { output: 5, diff: 0 } })]))
    open('Output')
    expect(await screen.findByText('Run not found.')).toBeInTheDocument()
  })
})

describe('token expiry in the Access panel', () => {
  const now = Date.parse('2026-11-12T12:00:00Z')

  it('describes when a token expires and when it was last used', () => {
    const base = { id: 't', name: 'ci', role: 'viewer' as const, createdAt: '' }
    expect(tokenLife({ ...base }, now)).toEqual({ text: 'no expiry · never used', expired: false })
    expect(tokenLife({ ...base, expiresAt: '2027-01-01T00:00:00Z' }, now)).toMatchObject({ expired: false })
    expect(tokenLife({ ...base, expiresAt: '2027-01-01T00:00:00Z' }, now).text).toMatch(/^expires .*2027/)
    const lapsed = tokenLife(
      { ...base, expiresAt: '2026-11-01T00:00:00Z', lastUsedAt: '2026-10-30T09:00:00Z' },
      now,
    )
    expect(lapsed.expired).toBe(true)
    expect(lapsed.text).toMatch(/^expired .* · last used /)
  })

  it('sends the chosen expiry when issuing a token, and none by default', async () => {
    const calls = mockApi({
      '/api/tokens': (init) =>
        init?.method === 'POST'
          ? { status: 201, body: { id: 'tok_2', name: 'ci', role: 'viewer', createdAt: '', token: 'ct_x' } }
          : { body: [] },
    })
    const user = userEvent.setup()
    render(<AccessPanel me={{ id: 'a', name: 'root', role: 'admin' }} />)
    await user.type(await screen.findByLabelText('Token name'), 'ci')
    await user.selectOptions(screen.getByLabelText('Token expiry'), 'Expires in 90 days')
    await user.click(screen.getByRole('button', { name: 'Issue token' }))
    await screen.findByText('ct_x')

    await user.type(screen.getByLabelText('Token name'), 'forever')
    await user.selectOptions(screen.getByLabelText('Token expiry'), 'No expiry')
    await user.click(screen.getByRole('button', { name: 'Issue token' }))
    await vi.waitFor(() => expect(calls.filter((call) => call.init?.method === 'POST')).toHaveLength(2))
    const posts = calls
      .filter((call) => call.init?.method === 'POST')
      .map((call) => JSON.parse(String(call.init!.body)))
    expect(posts).toEqual([
      { name: 'ci', role: 'viewer', expiresInDays: 90 },
      { name: 'forever', role: 'viewer' },
    ])
  })
})
