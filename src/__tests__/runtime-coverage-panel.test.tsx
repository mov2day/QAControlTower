import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api'
import { RuntimeCoveragePanel } from '../components/runtime/RuntimeCoveragePanel'
import type { Binding, RuntimeCoverageRow } from '../types'

const binding = { id: 'b1', runtime: 'claude-code', updatedAt: 'x', policyVersion: 1 } as unknown as Binding
const tower = { guard: async (_: string, action: () => Promise<unknown>) => void (await action()), busy: null } as never
const row = (over: Partial<RuntimeCoverageRow>): RuntimeCoverageRow => ({
  runtime: 'codex', bindingId: null, status: null, policyVersion: null, inSync: null, verification: null,
  guarantees: [{ guarantee: 'G6', title: 'Execute', tower: 'verified', manual: 'not-available' }],
  needsTowerRun: [], unavailable: [], ...over,
})

describe('RuntimeCoveragePanel', () => {
  afterEach(() => (cleanup(), vi.restoreAllMocks()))

  it('shows a row per runtime, warns when a guarantee needs a Tower run, and offers to create the missing one', async () => {
    vi.spyOn(api, 'runtimeCoverage').mockResolvedValue({
      reference: { bindingId: 'b1', runtime: 'claude-code', sharedHash: 'h' },
      runtimes: [
        row({ runtime: 'opencode' }),
        row({ runtime: 'claude-code', bindingId: 'b1', status: 'published', policyVersion: 1, inSync: true,
          verification: { ok: true, mode: 'readback', problems: [], checkedAt: '', version: '2.1.316' } }),
        row({ runtime: 'codex', needsTowerRun: ['G6'] }),
      ],
    })
    const replicate = vi.spyOn(api, 'replicate').mockResolvedValue({ results: [], runtimes: [] })
    render(<RuntimeCoveragePanel binding={binding} tower={tower} />)
    expect(await screen.findByText(/G6 hold only on runs started from the Tower/)).toBeTruthy()
    expect(screen.getByText(/Passed \(readback, 2.1.316\)/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Create for/ }))
    expect(replicate).toHaveBeenCalledWith('b1', { runtimes: ['opencode', 'codex'] })
  })
})
