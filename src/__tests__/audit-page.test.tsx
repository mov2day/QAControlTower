import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuditPage } from '../components/AuditPage'
import type { Binding } from '../types'

const rec = (seq: number, over: Record<string, unknown> = {}) => ({
  id: `evt_${seq}`,
  seq,
  at: `2026-01-01T00:00:${String(seq).padStart(2, '0')}Z`,
  kind: 'deny',
  title: `Event ${seq}`,
  detail: 'because',
  bindingId: 'bnd_1',
  runId: 'run_1',
  stage: null,
  policyVersion: 1,
  ruleId: 'PATH-DENIED',
  actor: 'alice (owner)',
  ...over,
})

let requests: string[]
let fail = false

const report = (over: Record<string, unknown> = {}) => ({
  ok: true,
  checked: 120,
  unchained: 3,
  problems: [],
  range: { fromSeq: 1, toSeq: 123 },
  missingRanges: [],
  retentionBoundary: true,
  head: { seq: 123, id: 'evt_123', hash: 'f'.repeat(64), at: '2026-01-01T00:02:03Z' },
  total: 123,
  ...over,
})

beforeEach(() => {
  requests = []
  fail = false
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, '')
      requests.push(path)
      const url = new URL(path, 'http://x')
      if (url.pathname === '/api/audit/verify') return new Response(JSON.stringify(report()))
      if (url.pathname === '/api/audit') {
        if (fail) return new Response(JSON.stringify({ error: 'database busy' }), { status: 500 })
        const cursor = url.searchParams.get('cursor')
        const events = cursor ? [rec(2), rec(1)] : [rec(4), rec(3)]
        return new Response(JSON.stringify({ events, nextCursor: cursor ? null : 3, total: 4 }))
      }
      return new Response('{}', { status: 404 })
    }),
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function Where() {
  const location = useLocation()
  return <output data-testid="where">{location.search}</output>
}

const open = (entry = '/audit') =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route
          path="/audit"
          element={<AuditPage bindings={[{ id: 'bnd_1', repositoryName: 'shop' } as Binding]} />}
        />
      </Routes>
      <Where />
    </MemoryRouter>,
  )

describe('Audit page', () => {
  it('lists the durable log with run links and says what was verified and what cannot be', async () => {
    open()
    expect(await screen.findByText('Event 4')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: /Open run run_1/ })[0]).toHaveAttribute('href', '/runs/run_1')
    const verification = await screen.findByRole('region', { name: 'Audit verification' })
    expect(within(verification).getByText(/120 of 123 event\(s\) checked/)).toBeInTheDocument()
    expect(within(verification).getByText(/3 older event\(s\) predate hash chaining/)).toBeInTheDocument()
    expect(within(verification).getByText(/starts mid-chain/)).toBeInTheDocument()
    expect(within(verification).getByText(/ffffffffffffffff/)).toBeInTheDocument()
    expect(
      within(verification).getByText(/cannot show that the newest events were deleted/),
    ).toBeInTheDocument()
  })

  it('sends filters to the server and keeps them in the address', async () => {
    const user = userEvent.setup()
    open()
    await screen.findByText('Event 4')
    await user.type(screen.getByLabelText('Actor'), 'alice')
    await waitFor(() => expect(requests.some((r) => r.includes('actor=alice'))).toBe(true))
    await user.selectOptions(screen.getByLabelText('Repository'), 'bnd_1')
    await user.selectOptions(screen.getByLabelText('Action'), 'deny')
    await waitFor(() =>
      expect(requests.some((r) => r.includes('bindingId=bnd_1') && r.includes('kind=deny'))).toBe(true),
    )
    expect(screen.getByTestId('where')).toHaveTextContent('kind=deny')
  })

  it('filters audit events by recorded runtime and launch path', async () => {
    const user = userEvent.setup()
    open()
    await screen.findByText('Event 4')
    await user.selectOptions(screen.getByLabelText('Runtime'), 'codex')
    await user.selectOptions(screen.getByLabelText('Launch path'), 'tower')
    await waitFor(() =>
      expect(
        requests.some((request) => request.includes('runtime=codex') && request.includes('launchPath=tower')),
      ).toBe(true),
    )
    expect(screen.getByTestId('where')).toHaveTextContent('runtime=codex')
    expect(screen.getByText(/Events without a recorded run context/)).toBeInTheDocument()
  })

  it('can filter runtime version and trust change events', async () => {
    const user = userEvent.setup()
    open()
    await screen.findByText('Event 4')
    await user.selectOptions(screen.getByLabelText('Action'), 'runtime-version')
    await waitFor(() =>
      expect(requests.some((request) => request.includes('kind=runtime-version'))).toBe(true),
    )
    await user.selectOptions(screen.getByLabelText('Action'), 'trust-change')
    await waitFor(() => expect(requests.some((request) => request.includes('kind=trust-change'))).toBe(true))
    await user.selectOptions(screen.getByLabelText('Action'), 'model-mismatch')
    await waitFor(() =>
      expect(requests.some((request) => request.includes('kind=model-mismatch'))).toBe(true),
    )
  })

  it('opens from a shared address with its filters already applied', async () => {
    open('/audit?ruleId=PATH-DENIED&runId=run_1')
    await screen.findByText('Event 4')
    expect(
      requests.some(
        (r) => r.startsWith('/api/audit?') && r.includes('ruleId=PATH-DENIED') && r.includes('runId=run_1'),
      ),
    ).toBe(true)
    expect(screen.getByLabelText('Rule')).toHaveValue('PATH-DENIED')
  })

  it('pages to older events with the cursor', async () => {
    const user = userEvent.setup()
    open()
    await screen.findByText('Event 4')
    await user.click(screen.getByRole('button', { name: 'Load older events' }))
    expect(await screen.findByText('Event 1')).toBeInTheDocument()
    expect(requests.some((r) => r.includes('cursor=3'))).toBe(true)
    expect(screen.queryByRole('button', { name: 'Load older events' })).not.toBeInTheDocument()
  })

  it('reports a failed search without hiding the page', async () => {
    fail = true
    open()
    expect(await screen.findByRole('alert')).toHaveTextContent('database busy')
    expect(screen.getByRole('heading', { name: 'Audit search' })).toBeInTheDocument()
  })
})
