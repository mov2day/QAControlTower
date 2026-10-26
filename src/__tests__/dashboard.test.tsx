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
  autoReview: { pass: 10, revise: 4, fail: 1, skipped: 2 },
  usage: {
    reportedRuns: 10,
    unreportedRuns: 2,
    totalTokens: 1_250_000,
    meanTokensPerRun: 125_000,
    reworkShare: 0.31,
    cost: 4.2,
    byStage: [
      { stage: 'research', tokens: 600_000 },
      { stage: 'plan', tokens: 400_000 },
    ],
    reworkRounds: [{ stage: 'research', rounds: 5 }],
    scopes: [
      { intent: 'analysis', runs: 4 },
      { intent: 'change', runs: 6 },
    ],
  },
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

  it('shows tokens, the rework share and the rework rounds per stage', async () => {
    serve(metrics())
    render(<Dashboard />)
    const usage = await screen.findByTestId('usage-summary')
    expect(within(usage).getByText('Tokens used').nextSibling).toHaveTextContent('1.3M')
    expect(within(usage).getByText('Tokens per run').nextSibling).toHaveTextContent('125.0k')
    expect(within(usage).getByText('Spent on rework').nextSibling).toHaveTextContent('31%')
    expect(within(usage).getByText('Rework rounds by stage')).toBeInTheDocument()
    expect(within(usage).getByText(/analysis 4 · change 6/)).toBeInTheDocument()
    expect(within(usage).getByText(/2 run\(s\) reported no tokens/)).toBeInTheDocument()
  })

  it('says spend is unknown, rather than zero, when the runtime reported nothing', async () => {
    serve(
      metrics({
        usage: {
          reportedRuns: 0,
          unreportedRuns: 3,
          totalTokens: 0,
          meanTokensPerRun: null,
          reworkShare: null,
          cost: 0,
          byStage: [],
          reworkRounds: [],
          scopes: [],
        },
      }),
    )
    render(<Dashboard />)
    expect(await screen.findByTestId('usage-none')).toHaveTextContent('spend is unknown')
    expect(screen.queryByText('Tokens used')).not.toBeInTheDocument()
  })

  it('shows plain opencode session usage separately from runs', async () => {
    const base = metrics()
    serve(
      metrics({ usage: { ...base.usage, manual: { sessions: 3, messages: 40, tokens: 82_000, cost: 0.4 } } }),
    )
    render(<Dashboard />)
    expect(await screen.findByTestId('usage-manual')).toHaveTextContent('82.0k tokens across 3 session(s)')
  })
})
