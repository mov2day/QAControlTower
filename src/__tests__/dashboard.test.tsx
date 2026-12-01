import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Dashboard } from '../components/Dashboard'
import type { Binding, Metrics, Run } from '../types'

const runtimeState = vi.hoisted(() => ({ data: null as unknown }))
vi.mock('../hooks/useRuntimes', () => ({ useRuntimes: () => runtimeState }))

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
  runtimeState.data = null
})

describe('Dashboard', () => {
  it('draws runs per day and outcomes from the server series', async () => {
    serve(
      metrics({
        daily: [
          { date: '2026-03-30', runs: 5, passed: 4, failed: 1, waiting: 0 },
          { date: '2026-03-31', runs: 7, passed: 5, failed: 2, waiting: 0 },
        ],
        previous: { runs: 6, passed: 3, finished: 6 },
      }),
    )
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    )
    expect(
      await screen.findByRole('img', { name: /2 days: 12 in total, busiest on 31 Mar with 7/ }),
    ).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '12 runs by outcome' })).toBeInTheDocument()
    expect(screen.getByText(/100% more/)).toBeInTheDocument()
  })
  it('still renders against a server that sends no series', async () => {
    serve(metrics())
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    )
    expect(await screen.findByText('Mean run time')).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /runs by outcome/ })).not.toBeInTheDocument()
  })
  it('requests metrics for the selected runtime and launch path', async () => {
    serve(metrics())
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    )
    const user = userEvent.setup()
    await user.selectOptions(await screen.findByLabelText('Dashboard runtime'), 'codex')
    await user.selectOptions(screen.getByLabelText('Dashboard launch path'), 'tower')
    await vi.waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(
            ([url]) => String(url).includes('runtime=codex') && String(url).includes('launchPath=tower'),
          ),
      ).toBe(true),
    )
  })
  it('links waiting runs and unpublished repositories to the right records', () => {
    serve(metrics())
    const run = {
      id: 'run-1',
      task: 'Review checkout',
      repositoryName: 'shop',
      status: 'awaiting_review',
    } as Run
    const binding = {
      id: 'binding-1',
      repositoryName: 'new-repo',
      publishedAt: null,
      status: 'draft',
    } as Binding
    render(
      <MemoryRouter>
        <Dashboard runs={[run]} bindings={[binding]} />
      </MemoryRouter>,
    )
    expect(screen.getByRole('link', { name: 'Review checkout' })).toHaveAttribute('href', '/runs/run-1')
    expect(screen.getByRole('link', { name: 'new-repo' })).toHaveAttribute(
      'href',
      '/bindings/binding-1/setup',
    )
  })

  it('identifies an untrusted Codex project as a publish-time observation', () => {
    serve(metrics())
    const binding = {
      id: 'codex-binding',
      repositoryName: 'codex-project',
      status: 'published',
      publishedAt: '2026-10-31',
      lastDeployment: { verification: { launch: { trust: 'untrusted' } } },
    } as Binding
    render(
      <MemoryRouter>
        <Dashboard bindings={[binding]} />
      </MemoryRouter>,
    )
    expect(
      screen.getByText('Codex project was untrusted in the Tower home at the last publish check'),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'codex-project' })).toHaveAttribute(
      'href',
      '/bindings/codex-binding',
    )
  })

  it('links changed published skills to the repository skills tab', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (url: string) =>
          new Response(
            JSON.stringify(url.includes('/api/skills?') ? [{ id: 'checkout', hash: 'new' }] : metrics()),
            {
              status: 200,
            },
          ),
      ),
    )
    const binding = {
      id: 'shop-binding',
      repositoryName: 'shop',
      repositoryPath: '/tmp/shop',
      status: 'published',
      publishedAt: '2026-10-31',
      lastDeployment: { verification: {}, skills: [{ id: 'checkout', hash: 'old' }] },
    } as Binding
    render(
      <MemoryRouter>
        <Dashboard bindings={[binding]} />
      </MemoryRouter>,
    )
    expect(await screen.findByText('Published skill changed: checkout')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'shop' })).toHaveAttribute(
      'href',
      '/bindings/shop-binding/policy/skills',
    )
  })

  it('shows an untested runtime for a configured repository', () => {
    serve(metrics())
    runtimeState.data = { runtimes: [{ id: 'codex', version: { status: 'untested' } }] }
    const binding = {
      id: 'codex-binding',
      repositoryName: 'codex-project',
      runtime: 'codex',
      status: 'published',
      publishedAt: '2026-10-31',
    } as Binding
    render(
      <MemoryRouter>
        <Dashboard bindings={[binding]} />
      </MemoryRouter>,
    )
    expect(screen.getByText('Codex version needs attention')).toBeInTheDocument()
  })

  it('shows headline numbers, the rules that blocked work and why humans were needed', async () => {
    serve(metrics())
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    )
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
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    )
    expect(await screen.findByText(/No runs await a decision/)).toBeInTheDocument()
    expect(screen.queryByText('Mean run time')).not.toBeInTheDocument()
  })

  it('shows tokens, the rework share and the rework rounds per stage', async () => {
    serve(metrics())
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    )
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
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('usage-none')).toHaveTextContent('spend is unknown')
    expect(screen.queryByText('Tokens used')).not.toBeInTheDocument()
  })

  it('shows unattributed usage separately from runs without claiming all sessions were manual', async () => {
    const base = metrics()
    serve(
      metrics({ usage: { ...base.usage, manual: { sessions: 3, messages: 40, tokens: 82_000, cost: 0.4 } } }),
    )
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('usage-manual')).toHaveTextContent('82.0k tokens across 3 session(s)')
    expect(screen.getByTestId('usage-manual')).toHaveTextContent('events awaiting attribution')
  })

  it('breaks unattributed usage down by configured runtime and leaves unavailable usage uncounted', async () => {
    const base = metrics()
    serve(
      metrics({
        usage: {
          ...base.usage,
          manual: { sessions: 2, messages: 2, tokens: 100, cost: 0 },
          unattributedByRuntime: [
            { runtime: 'codex', sessions: 1, messages: 1, tokens: 75, cost: 0 },
            { runtime: 'unknown', sessions: 1, messages: 1, tokens: 25, cost: 0 },
          ],
        },
      }),
    )
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    )
    const summary = await screen.findByTestId('usage-manual')
    expect(summary).toHaveTextContent('Codex: 75 tokens across 1 session(s)')
    expect(summary).toHaveTextContent('Unknown runtime: 25 tokens across 1 session(s)')
    expect(summary).toHaveTextContent('Unobserved usage is not counted')
  })
})
