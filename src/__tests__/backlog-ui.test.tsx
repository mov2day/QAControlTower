import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { explain, TestHistoryPanel } from '../components/TestHistoryPanel'
import { describeSchedule, placeholdersOf, TriggersPanel } from '../components/TriggersPanel'
import type { Binding, RunTrigger, TestHistory, TestHistoryEntry } from '../types'

type Handler = (init: RequestInit | undefined) => { status?: number; body: unknown }

function mockApi(routes: Record<string, Handler>) {
  const calls: { path: string; method: string; body: unknown }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, '')
      calls.push({
        path,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : null,
      })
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

const binding = { id: 'bnd_1', repositoryName: 'shop' } as Binding

const trigger = (overrides: Partial<RunTrigger>): RunTrigger => ({
  id: 'trg_1',
  bindingId: 'bnd_1',
  name: 'Nightly regression',
  kind: 'schedule',
  task: 'Run the regression suite',
  enabled: true,
  schedule: { time: '02:30', days: [] },
  nextRunAt: '2026-11-13T02:30:00Z',
  createdAt: '',
  createdBy: 'root (admin)',
  last: null,
  ...overrides,
})

describe('trigger wording', () => {
  it('describes a schedule in words', () => {
    expect(describeSchedule({ time: '02:30', days: [] })).toBe('Every day at 02:30')
    expect(describeSchedule({ time: '06:15', days: [5, 1, 3, 2, 4] })).toBe('Weekdays at 06:15')
    expect(describeSchedule({ time: '09:00', days: [4, 1] })).toBe('Mon, Thu at 09:00')
    expect(placeholdersOf('Test {{pr}} on {{ branch }} and {{pr}}')).toEqual(['pr', 'branch'])
  })
})

describe('TriggersPanel', () => {
  const show = (role: 'owner' | 'viewer' = 'owner') =>
    render(
      <MemoryRouter>
        <TriggersPanel binding={binding} role={role} />
      </MemoryRouter>,
    )

  it('lists triggers with what happened last, and the runs waiting their turn', async () => {
    mockApi({
      '/api/triggers': () => ({
        body: {
          triggers: [
            trigger({
              last: {
                at: '2026-11-12T02:30:00Z',
                outcome: 'started',
                runId: 'run_7',
                detail: 'Run started.',
              },
            }),
            trigger({
              id: 'trg_2',
              name: 'PR tests',
              kind: 'webhook',
              task: 'Write tests for {{pr}}',
              schedule: undefined,
              enabled: false,
              last: {
                at: '2026-11-12T08:00:00Z',
                outcome: 'refused',
                runId: null,
                detail: 'Publish the binding.',
              },
            }),
          ],
          queue: [
            {
              id: 'que_1',
              bindingId: 'bnd_1',
              task: 'Add cart tests',
              source: 'manual',
              triggerId: null,
              requestedBy: 'ana (owner)',
              requestedAt: '2026-11-12T09:00:00Z',
            },
          ],
        },
      }),
    })
    show()
    const nightly = (await screen.findByRole('rowheader', { name: /Nightly regression/ })).closest('tr')!
    expect(within(nightly).getByText('Every day at 02:30')).toBeInTheDocument()
    expect(within(nightly).getByRole('link', { name: 'run_7' })).toHaveAttribute('href', '/runs/run_7')
    expect(within(nightly).getByRole('button', { name: 'Run now' })).toBeEnabled()

    const hook = screen.getByRole('rowheader', { name: /PR tests/ }).closest('tr')!
    expect(within(hook).getByText(/Publish the binding/)).toBeInTheDocument()
    // A task with placeholders cannot be run from here: nothing would fill them.
    expect(within(hook).queryByRole('button', { name: 'Run now' })).not.toBeInTheDocument()
    expect(within(hook).getByRole('button', { name: 'Resume' })).toBeInTheDocument()

    expect(screen.getByRole('heading', { name: 'Waiting for this repository (1)' })).toBeInTheDocument()
    expect(screen.getByText('Add cart tests')).toBeInTheDocument()
  })

  it('adds a webhook trigger and shows its token once with how to call it', async () => {
    const calls = mockApi({
      '/api/triggers': (init) =>
        init?.method === 'POST'
          ? {
              status: 201,
              body: {
                trigger: trigger({
                  id: 'trg_9',
                  name: 'PR tests',
                  kind: 'webhook',
                  task: 'Write tests for {{pr}}',
                }),
                token: 'ctt_secret_once',
              },
            }
          : { body: { triggers: [], queue: [] } },
    })
    const user = userEvent.setup()
    show()
    expect(await screen.findByText('No triggers yet.')).toBeInTheDocument()
    const add = screen.getByRole('button', { name: 'Add trigger' })
    expect(add).toBeDisabled()

    await user.type(screen.getByLabelText('Name'), 'PR tests')
    await user.type(screen.getByLabelText('Task'), 'Write tests for {{{{pr}}')
    // On a schedule nothing could fill the placeholder.
    expect(screen.getByRole('alert')).toHaveTextContent('cannot have')
    expect(add).toBeDisabled()
    await user.selectOptions(screen.getByLabelText('Starts'), 'When a webhook is called')
    await user.click(add)

    expect(await screen.findByText('ctt_secret_once')).toBeInTheDocument()
    expect(screen.getByText(/curl -X POST .*\/api\/triggers\/trg_9\/fire/)).toHaveTextContent('"pr":"…"')
    const posted = calls.find((call) => call.method === 'POST')!
    expect(posted.body).toEqual({
      bindingId: 'bnd_1',
      name: 'PR tests',
      kind: 'webhook',
      task: 'Write tests for {{pr}}',
    })
  })

  it('sends the time and days of a schedule, and lets a viewer look but not change', async () => {
    const calls = mockApi({
      '/api/triggers': (init) =>
        init?.method === 'POST'
          ? { status: 201, body: { trigger: trigger({}) } }
          : { body: { triggers: [trigger({})], queue: [] } },
    })
    const user = userEvent.setup()
    const owner = show()
    await screen.findByRole('rowheader', { name: /Nightly regression/ })
    await user.type(screen.getByLabelText('Name'), 'Weekly')
    await user.type(screen.getByLabelText('Task'), 'Run the full regression suite')
    await user.click(screen.getByLabelText('Mon'))
    await user.click(screen.getByRole('button', { name: 'Add trigger' }))
    await screen.findByText('Trigger "Nightly regression" added.')
    expect(calls.find((call) => call.method === 'POST')!.body).toMatchObject({
      kind: 'schedule',
      schedule: { time: '02:00', days: [1] },
    })
    owner.unmount()

    show('viewer')
    await screen.findByRole('rowheader', { name: /Nightly regression/ })
    expect(screen.queryByRole('button', { name: 'Run now' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Add a trigger' })).not.toBeInTheDocument()
  })
})

describe('TestHistoryPanel', () => {
  const test = (overrides: Partial<TestHistoryEntry>): TestHistoryEntry => ({
    identity: 'a',
    suite: 'cart',
    name: 'adds an item',
    file: 'cart.spec.ts',
    verdict: 'flaky',
    runs: 5,
    passed: 4,
    failed: 0,
    flakyRuns: 1,
    flips: 0,
    history: [
      { runId: 'run_5', outcome: 'passed' },
      { runId: 'run_4', outcome: 'flaky' },
    ],
    lastFailedRunId: 'run_4',
    meanDurationMs: 120,
    ...overrides,
  })
  const history = (overrides: Partial<TestHistory> = {}): TestHistory => ({
    available: true,
    runsConsidered: 30,
    runsWithResults: 5,
    totals: { tests: 3, flaky: 1, failing: 1, stable: 1 },
    tests: [
      test({}),
      test({ identity: 'b', name: 'totals the cart', verdict: 'failing', failed: 2, flakyRuns: 0, flips: 1 }),
      test({ identity: 'c', name: 'empties the cart', verdict: 'stable', passed: 5, flakyRuns: 0 }),
    ],
    clusters: [
      {
        fingerprint: 'fp1',
        category: 'assertion_failure',
        title: 'Expected total 30, got 25',
        occurrences: 4,
        runs: 3,
        firstSeen: '2026-11-01T00:00:00Z',
        lastSeen: '2026-11-12T00:00:00Z',
        lastRunId: 'run_5',
      },
    ],
    ...overrides,
  })
  const show = () =>
    render(
      <MemoryRouter>
        <TestHistoryPanel bindingId="bnd_1" />
      </MemoryRouter>,
    )

  it('explains each verdict', () => {
    expect(explain(test({}))).toBe('Failed then passed on retry in 1 of 5 runs')
    expect(explain(test({ flakyRuns: 0, flips: 3 }))).toBe(
      'Changed between passing and failing 3 times in 5 runs',
    )
    expect(explain(test({ verdict: 'failing', failed: 2 }))).toBe(
      'Failed in its latest run (2 of 5 runs failed)',
    )
    expect(explain(test({ verdict: 'stable', passed: 5 }))).toBe('Passed in 5 of 5 runs')
  })

  it('shows what needs attention first, with the rest one click away, and recurring failures', async () => {
    mockApi({ '/api/bindings/bnd_1/test-history': () => ({ body: history() }) })
    const user = userEvent.setup()
    show()
    expect(await screen.findByRole('rowheader', { name: /adds an item/ })).toBeInTheDocument()
    expect(screen.getByRole('rowheader', { name: /totals the cart/ })).toBeInTheDocument()
    expect(screen.queryByRole('rowheader', { name: /empties the cart/ })).not.toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: 'Newest first: passed, flaky' })).toHaveLength(2)

    await user.click(screen.getByRole('button', { name: 'All (3)' }))
    expect(screen.getByRole('rowheader', { name: /empties the cart/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Failing (1)' }))
    expect(screen.queryByRole('rowheader', { name: /adds an item/ })).not.toBeInTheDocument()

    expect(screen.getByText('Expected total 30, got 25')).toBeInTheDocument()
    expect(screen.getByText(/assertion failure · 4 times in 3 runs/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Latest run' })).toHaveAttribute('href', '/runs/run_5')
  })

  it('says what to do when there is nothing to show', async () => {
    mockApi({
      '/api/bindings/bnd_1/test-history': () => ({
        body: history({ totals: { tests: 0, flaky: 0, failing: 0, stable: 0 }, tests: [], clusters: [] }),
      }),
    })
    show()
    expect(await screen.findByText(/No test results in this repository's last 30 runs/)).toBeInTheDocument()
    cleanup()

    mockApi({ '/api/bindings/bnd_1/test-history': () => ({ body: history({ available: false }) }) })
    show()
    expect(await screen.findByText(/needs the SQLite store/)).toBeInTheDocument()
  })
})
