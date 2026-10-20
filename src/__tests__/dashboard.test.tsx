import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Dashboard } from '../components/Dashboard'
import type { Metrics } from '../types'

const metrics = (overrides: Partial<Metrics> = {}): Metrics => ({
  windowDays: 30,
  generatedAt: '2026-03-31T00:00:00Z',
  runs: { total: 12, byStatus: { passed: 9, failed: 3 }, meanMinutes: 7.5, meanRepairs: 0.4 },
  denials: [
    { ruleId: 'PATH-OUTSIDE-REPOSITORY', count: 5 },
    { ruleId: 'SKILL-NOT-SELECTED', count: 2 },
  ],
  escalations: [{ reason: 'assertion_changed', count: 3 }],
  reviewTurnaround: { decided: 6, waiting: 2, meanMinutes: 95, maxMinutes: 300 },
  autoReview: { pass: 10, revise: 4, fail: 1 },
  repositories: [{ name: 'storefront-web', runs: 12, passed: 9, denials: 7 }],
  ...overrides,
})

const serve = (body: Metrics) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
  )

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Dashboard', () => {
  it('shows headline numbers, the rules that blocked work and why humans were needed', async () => {
    serve(metrics())
    render(<Dashboard />)
    const tiles = await screen.findByRole('region', { name: 'Dashboard' })
    expect(within(tiles).getByText('Runs', { selector: 'dt' }).nextSibling).toHaveTextContent('12')
    expect(within(tiles).getByText('Mean run time').nextSibling).toHaveTextContent('7.5 min')
    // 95 minutes reads as hours.
    expect(within(tiles).getByText('Mean time to decide').nextSibling).toHaveTextContent('1.6 h')
    expect(within(tiles).getByText('Waiting for a human').nextSibling).toHaveTextContent('2')
    expect(within(tiles).getByText('PATH-OUTSIDE-REPOSITORY')).toBeInTheDocument()
    expect(within(tiles).getByText('assertion changed')).toBeInTheDocument()
    expect(within(tiles).getByText('storefront-web')).toBeInTheDocument()
  })

  it('says so plainly when nothing happened', async () => {
    serve(
      metrics({
        runs: { total: 0, byStatus: {}, meanMinutes: null, meanRepairs: null },
        denials: [],
        escalations: [],
        reviewTurnaround: { decided: 0, waiting: 0, meanMinutes: null, maxMinutes: null },
        repositories: [],
      }),
    )
    render(<Dashboard />)
    expect(await screen.findByText('Nothing has been blocked in this window.')).toBeInTheDocument()
    expect(screen.getByText('No run was escalated.')).toBeInTheDocument()
    expect(screen.getByText('Mean run time').nextSibling).toHaveTextContent('–')
  })
})
