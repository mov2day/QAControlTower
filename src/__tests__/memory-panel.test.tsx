import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryPanel } from '../components/MemoryPanel'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const entry = (id: string, status: string, content: string) => ({
  id, bindingId: 'b1', kind: 'command', content, sourceRunId: null, evidenceRef: null, status, createdAt: '', expiresAt: null, decidedBy: null,
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('MemoryPanel', () => {
  it('lists entries and approves a proposed one through the guard', async () => {
    const calls: string[] = []
    let approved = false
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (init?.method === 'POST') {
        approved = true
        return json(entry('m1', 'approved', 'pnpm test'))
      }
      return json({ entries: [entry('m1', approved ? 'approved' : 'proposed', 'pnpm test')], counts: {} })
    }))
    const guard = vi.fn(async (_label: string, action: () => Promise<unknown>) => void (await action()))
    render(<MemoryPanel bindingId="b1" guard={guard} />)
    expect(await screen.findByText(/pnpm test/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull())
    expect(guard).toHaveBeenCalledWith('approve', expect.any(Function))
    expect(calls.some((call) => call.includes('POST') && call.endsWith('/memory/m1/approve'))).toBe(true)
  })

  it('renders nothing when memory is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'needs sqlite' }, 503)))
    const { container } = render(<MemoryPanel bindingId="b1" guard={vi.fn()} />)
    await waitFor(() => expect(container.innerHTML).toBe(''))
  })
})
