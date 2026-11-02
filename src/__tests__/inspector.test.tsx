import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RunInspector } from '../components/inspector/RunInspector'
import { formatDuration } from '../lib/trace'
import type { Role, Run, TraceEvent } from '../types'

const event = (seq: number, over: Partial<TraceEvent> = {}): TraceEvent => ({
  schema: 1,
  eventId: `ev${seq}`,
  seq,
  source: 'plugin',
  producerId: 'plugin-p1',
  producerSeq: seq,
  sourceTime: `2026-01-01T00:00:${String(seq).padStart(2, '0')}.000Z`,
  receivedAt: `2026-01-01T00:00:${String(seq).padStart(2, '0')}.000Z`,
  bindingId: 'bnd_1',
  runId: 'run_1',
  attemptId: 'att_2',
  sessionId: 'ses_1',
  parentSessionId: null,
  callId: null,
  parentEventId: null,
  category: 'tool',
  status: 'completed',
  tool: 'read',
  target: 'src/cart.ts',
  agentId: null,
  ruleId: null,
  policyHash: null,
  exitCode: null,
  summary: `event ${seq}`,
  payload: null,
  redaction: { applied: false, markers: 0, policy: 1 },
  artifactIds: [],
  unresolved: false,
  ...over,
})

const EVENTS: TraceEvent[] = [
  event(1, {
    category: 'stage',
    status: 'started',
    summary: 'Execute attempt started',
    source: 'tower',
    attemptId: 'att_1',
  }),
  event(2, {
    category: 'command',
    status: 'completed',
    tool: 'bash',
    target: 'npm test',
    exitCode: 1,
    summary: 'bash completed (exit 1)',
    callId: 'c1',
    attemptId: 'att_1',
  }),
  event(3, {
    category: 'policy',
    status: 'denied',
    tool: 'edit',
    target: 'src/cart.ts',
    ruleId: 'PATH-DENIED',
    policyHash: 'ab'.repeat(32),
    summary: 'edit denied by PATH-DENIED',
    callId: 'c2',
    agentId: 'executer',
  }),
  event(4, {
    category: 'policy',
    status: 'allowed',
    tool: 'bash',
    target: 'npm run lint',
    summary: 'bash allowed',
    callId: 'c3',
  }),
  event(5, {
    category: 'command',
    status: 'completed',
    tool: 'bash',
    target: 'npm test',
    exitCode: 0,
    summary: 'bash completed (exit 0)',
    callId: 'c4',
  }),
  event(6, {
    category: 'command',
    status: 'completed',
    tool: 'bash',
    target: 'echo',
    exitCode: null,
    summary: 'bash completed',
    callId: 'c5',
    receivedAt: '2026-01-01T00:05:00.000Z',
  }),
]

const stage = (attemptId: string, output: string) => ({
  stage: 'execute' as const,
  agentId: 'executer',
  status: 'passed' as const,
  sessionId: 'ses_1',
  attemptId,
  startedAt: null,
  endedAt: null,
  output,
  diff: '',
  denials: [],
  commands: [{ command: 'npm test', exit: 1, output: '' }],
  flags: [],
  review: null,
  error: null,
})

const baseRun = (over: Partial<Run> = {}): Run =>
  ({
    id: 'run_1',
    bindingId: 'bnd_1',
    repositoryPath: '/r',
    repositoryName: 'shop',
    policyVersion: 3,
    task: 'Fix the cart total',
    status: 'passed',
    stages: [stage('att_2', 'second try')],
    repairs: [],
    escalation: null,
    startedAt: '2026-01-01T00:00:00Z',
    endedAt: '2026-01-01T00:10:00Z',
    snapshot: {
      schema: 1,
      hash: 'c'.repeat(64),
      capturedAt: '2026-01-01T00:00:00Z',
      bindingId: 'bnd_1',
      policyVersion: 3,
      compilerVersion: 9,
      deployedAt: 'then',
      instructions: [{ agentId: 'executer', hash: 'd'.repeat(64) }],
      skills: [],
      verificationOk: true,
      orgPolicyHash: '',
      configHash: null,
      defaultModel: null,
      agents: [],
      pipeline: [],
      budgets: { maxRunMinutes: 5, maxRepairAttempts: 1 },
    },
    ...over,
  }) as Run

interface World {
  run: Run
  events: TraceEvent[]
  failEvents: boolean
  requests: string[]
  posts: { path: string; body: unknown }[]
  /** Overrides the answer to a POST; return undefined for the default. */
  post?: (path: string, body: Record<string, unknown>) => Response | undefined
}

let world: World

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

function install() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, '')
      world.requests.push(path)
      const url = new URL(path, 'http://x')
      const p = url.pathname
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}'))
        world.posts.push({ path: p, body })
        return world.post?.(p, body) ?? json({ run: world.run, request: {}, replay: false })
      }
      if (p === '/api/runs/run_1') {
        return json({
          run: world.run,
          inspector: true,
          events: world.events.length,
          storage: { durable: true, degraded: false, lastError: null, lastErrorAt: null },
          coverage: {
            total: world.events.length,
            firstSeq: 1,
            lastSeq: 6,
            byCategory: { command: 3, policy: 2, stage: 1 },
            incompleteCalls: [{ callId: 'c3', tool: 'bash', target: 'npm run lint', sessionId: 'ses_1' }],
            unresolved: 0,
            producers: [
              { producerId: 'plugin-p1', received: 6, gaps: [{ from: 7, to: 8 }], declaredLost: [] },
            ],
            caveats: ['A permitted call without a completion event is incomplete, not successful.'],
          },
        })
      }
      if (p === '/api/runs/missing') return json({ error: 'Run not found.' }, 400)
      if (p === '/api/runs/run_1/events') {
        if (world.failEvents) return json({ error: 'boom' }, 500)
        const after = Number(url.searchParams.get('after') ?? 0)
        let list = world.events.filter((e) => e.seq > after)
        const category = url.searchParams.get('category')
        if (category) list = list.filter((e) => e.category === category)
        if (url.searchParams.get('attention') === '1')
          list = list.filter((e) => e.status === 'denied' || (e.exitCode ?? 0) !== 0)
        const attempt = url.searchParams.get('attemptId')
        if (attempt) list = list.filter((e) => attempt.split(',').includes(e.attemptId ?? ''))
        return json({ events: list, nextAfter: list.at(-1)?.seq ?? null, hasMore: false })
      }
      const one = /^\/api\/runs\/run_1\/events\/(.+)$/.exec(p)
      if (one) {
        const found = world.events.find((e) => e.eventId === one[1])
        return found ? json(found) : json({ error: 'Event not found.' }, 404)
      }
      if (p === '/api/runs/run_1/attempts')
        return json({
          attempts: [
            {
              id: 'att_1',
              stage: stage('att_1', 'first try'),
              ordinal: 1,
              cause: 'initial',
              previousAttemptId: null,
              supersededBy: 'repair',
              archivedAt: 'x',
            },
          ],
          current: world.run.stages,
        })
      if (p === '/api/runs/run_1/ledger')
        return json({
          runId: 'run_1',
          task: 'Fix the cart total',
          status: 'passed',
          scope: {
            intent: 'analysis',
            stages: ['research'],
            skipped: ['plan', 'implement'],
            source: 'auto',
            reason: 'The request asks for analysis.',
            matched: ['explain'],
          },
          usage: {
            reported: true,
            total: {
              input: 1200,
              output: 300,
              reasoning: 0,
              cacheRead: 0,
              cacheWrite: 0,
              cost: 0.0123,
              reportedMessages: 2,
            },
            totalTokens: 1500,
            byStage: [],
            workTokens: 1000,
            reworkTokens: 300,
            reviewTokens: 200,
            reworkShare: 0.2,
            contextEstimatedTokens: 800,
          },
          entries: [
            {
              at: '2026-01-01T00:00:00Z',
              kind: 'attempt',
              stage: 'research',
              title: 'research attempt 1 (initial): passed',
              detail: '30s',
              tokens: 1000,
              contextTokens: 400,
            },
            {
              at: '2026-01-01T00:01:00Z',
              kind: 'review',
              stage: 'research',
              title: 'research review round 1: pass',
              detail: '0 blocking, 1 minor',
              tokens: null,
              contextTokens: null,
            },
          ],
        })
      if (p === '/api/runs/run_1/snapshot')
        return json(
          world.run.snapshot
            ? { available: true, snapshot: world.run.snapshot }
            : { available: false, reason: 'This run predates configuration snapshots.' },
        )
      if (p === '/api/audit')
        return json({
          events: [{ id: 'evt_1', actor: 'alice (owner)', title: 'Run accepted', seq: 1 }],
          nextCursor: null,
          total: 1,
        })
      return json({ error: 'no stub' }, 404)
    }),
  )
}

function Where() {
  const location = useLocation()
  return <output data-testid="where">{location.pathname + location.search}</output>
}

const open = (entry = '/runs/run_1', role: Role = 'owner') =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/runs/:runId" element={<RunInspector role={role} />} />
      </Routes>
      <Where />
    </MemoryRouter>,
  )

beforeEach(() => {
  localStorage.clear()
  world = { run: baseRun(), events: EVENTS, failEvents: false, requests: [], posts: [] }
  install()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Run Inspector', () => {
  it('formats long durations without unreadable minute counts', () => {
    expect(formatDuration(90)).toBe('90s')
    expect(formatDuration(3_900)).toBe('1 h 5 min')
    expect(formatDuration(90_000)).toBe('1 d 1 h')
    expect(formatDuration(Number.NaN)).toBe('not recorded')
  })

  it('filters the timeline from the stage rail and clears the selection', async () => {
    const user = userEvent.setup()
    open()
    const rail = await screen.findByRole('navigation', { name: 'Filter by stage' })
    await user.click(within(rail).getByRole('button', { name: /Execute/ }))
    expect(screen.getByTestId('where')).toHaveTextContent('stage=execute')
    await user.click(within(rail).getByRole('button', { name: 'All stages' }))
    expect(screen.getByTestId('where')).not.toHaveTextContent('stage=execute')
  })

  it('closes the selected event drawer with Escape', async () => {
    const user = userEvent.setup()
    open()
    await user.click(await screen.findByRole('option', { name: /edit denied by PATH-DENIED/ }))
    expect(screen.getByRole('complementary', { name: 'Selected event' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('complementary', { name: 'Selected event' })).not.toBeInTheDocument()
  })

  it('applies a quick event filter while keeping advanced filters collapsed', async () => {
    const user = userEvent.setup()
    open()
    const chips = await screen.findByRole('group', { name: 'Quick event filters' })
    const policy = within(chips).getByRole('button', { name: 'Policy decisions' })
    await user.click(policy)
    expect(policy).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('where')).toHaveTextContent('category=policy')
    expect(screen.getByText('More filters').closest('details')).not.toHaveAttribute('open')
  })

  it('shows the outcome, historical policy, who started it and what could not be proven', async () => {
    open()
    expect(await screen.findByRole('heading', { name: 'Fix the cart total' })).toBeInTheDocument()
    const overview = screen.getByRole('region', { name: 'Run overview' })
    expect(within(overview).getByText('passed')).toBeInTheDocument()
    expect(within(overview).getByText('cccccccccccc')).toBeInTheDocument()
    expect(within(overview).getByText('1 incomplete')).toBeInTheDocument()
    expect(await screen.findByText(/started by alice \(owner\)/)).toBeInTheDocument()
  })

  it('groups events by attempt, marks failures, incomplete calls and unknown exits', async () => {
    open()
    const timeline = await screen.findByRole('listbox', { name: 'Trace events' })
    expect(within(timeline).getByText(/Execute #1 \(superseded\)/)).toBeInTheDocument()
    expect(within(timeline).getByText(/Execute #2/)).toBeInTheDocument()
    expect(within(timeline).getByText('exit 1')).toBeInTheDocument()
    expect(within(timeline).getByText('exit 0')).toBeInTheDocument()
    expect(within(timeline).getByText('exit unknown')).toBeInTheDocument()
    expect(within(timeline).getByText('incomplete')).toBeInTheDocument()
    expect(within(timeline).getByText('delayed')).toBeInTheDocument()
  })

  it('shows details for a selected event, with unavailable fields said plainly', async () => {
    const user = userEvent.setup()
    open()
    await user.click(await screen.findByRole('option', { name: /edit denied by PATH-DENIED/ }))
    const details = await screen.findByRole('region', { name: 'Event details' })
    expect(within(details).getByText('PATH-DENIED')).toBeInTheDocument()
    expect(within(details).getByText('abababababab')).toBeInTheDocument()
    expect(within(details).getByText(/not a re-evaluation/)).toBeInTheDocument()
    expect(within(details).getByText('executer')).toBeInTheDocument()
    expect(screen.getByTestId('where')).toHaveTextContent('event=ev3')

    await user.click(screen.getByRole('option', { name: /bash completed \(exit 1\)/ }))
    const d2 = await screen.findByRole('region', { name: 'Event details' })
    expect(within(d2).getAllByText('not reported').length).toBeGreaterThan(0)
    expect(within(d2).getByText(/execution failure/)).toBeInTheDocument()
    expect(within(d2).getByText(/no structured test evidence/)).toBeInTheDocument()
  })

  it('shows recorded command provenance and leaves older event provenance unreported', async () => {
    const user = userEvent.setup()
    world.events = world.events.map((entry) =>
      entry.eventId === 'ev2'
        ? { ...entry, payload: { exitSource: 'tower-executor', enforcement: 'tower-executor' } }
        : entry,
    )
    open()
    await user.click(await screen.findByRole('option', { name: /bash completed \(exit 1\)/ }))
    const details = await screen.findByRole('region', { name: 'Event details' })
    expect(within(details).getByText('Tower executor')).toBeInTheDocument()
    expect(within(details).getByText('Tower executor and sandbox')).toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: /edit denied by PATH-DENIED/ }))
    expect(
      within(await screen.findByRole('region', { name: 'Event details' })).getAllByText('not reported')
        .length,
    ).toBeGreaterThan(0)
  })

  it('explains an incomplete call instead of implying success, and an unknown exit', async () => {
    const user = userEvent.setup()
    open()
    await user.click(await screen.findByRole('option', { name: /bash allowed/ }))
    expect(await screen.findByText(/incomplete, not known to have succeeded/)).toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: /bash completed.*echo/ }))
    expect(await screen.findByText(/did not report an exit code/)).toBeInTheDocument()
  })

  it('opens an event from a deep link and survives a reload of the same address', async () => {
    open('/runs/run_1?event=ev5')
    const details = await screen.findByRole('region', { name: 'Event details' })
    expect(within(details).getByRole('heading', { name: 'bash completed (exit 0)' })).toBeInTheDocument()
    cleanup()
    open('/runs/run_1?event=ev5')
    expect(await screen.findByRole('heading', { name: 'bash completed (exit 0)' })).toBeInTheDocument()
  })

  it('fetches a deep-linked event that has not been loaded into the list', async () => {
    world.events = [...EVENTS]
    world.events[2] = { ...world.events[2], category: 'review' }
    open('/runs/run_1?event=ev3&category=command')
    expect(await screen.findByRole('heading', { name: 'edit denied by PATH-DENIED' })).toBeInTheDocument()
    expect(world.requests.some((r) => r.endsWith('/events/ev3'))).toBe(true)
  })

  it('says so when a linked event does not exist', async () => {
    open('/runs/run_1?event=nope')
    expect(await screen.findByText(/Event nope was not found/)).toBeInTheDocument()
  })

  it('moves through events with the keyboard', async () => {
    const user = userEvent.setup()
    open()
    const first = await screen.findByRole('option', { name: /Execute attempt started/ })
    first.focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('option', { name: /bash completed \(exit 1\)/ })).toHaveFocus()
    expect(screen.getByRole('option', { name: /bash completed \(exit 1\)/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await user.keyboard('{ArrowDown}{ArrowUp}')
    expect(screen.getByTestId('where')).toHaveTextContent('event=ev2')
    await user.keyboard('{End}')
    expect(screen.getByTestId('where')).toHaveTextContent('event=ev6')
    await user.keyboard('{Home}')
    expect(screen.getByTestId('where')).toHaveTextContent('event=ev1')
  })

  it('applies filters on the server and keeps them in the address', async () => {
    const user = userEvent.setup()
    open()
    await screen.findByRole('listbox', { name: 'Trace events' })
    await user.click(screen.getByText('More filters'))
    await user.selectOptions(screen.getByLabelText('Event type'), 'policy')
    await waitFor(() => expect(world.requests.some((r) => r.includes('category=policy'))).toBe(true))
    expect(screen.getByTestId('where')).toHaveTextContent('category=policy')

    await user.click(screen.getByLabelText('Only what needs attention'))
    await waitFor(() => expect(world.requests.some((r) => r.includes('attention=1'))).toBe(true))
    expect(screen.getByTestId('where')).toHaveTextContent('attention=1')
  })

  it('filters a whole stage across its attempts', async () => {
    const user = userEvent.setup()
    open()
    await screen.findByRole('listbox', { name: 'Trace events' })
    await user.click(screen.getByText('More filters'))
    await user.selectOptions(screen.getByLabelText('Stage'), 'execute')
    await waitFor(() => expect(world.requests.some((r) => r.includes('attemptId=att_1%2Catt_2'))).toBe(true))
  })

  it('says plainly when nothing matches a filter', async () => {
    const user = userEvent.setup()
    world.events = []
    open('/runs/run_1')
    expect(await screen.findByText(/No trace events were captured/)).toBeInTheDocument()
    await user.click(screen.getByText('More filters'))
    await user.selectOptions(screen.getByLabelText('Event type'), 'review')
    expect(await screen.findByText(/No events match these filters/)).toBeInTheDocument()
  })

  it('keeps what it has and says it is disconnected when the Tower stops answering', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    open()
    await screen.findByRole('listbox', { name: 'Trace events' })
    world.failEvents = true
    await act(async () => {
      vi.advanceTimersByTime(2100)
    })
    expect(await screen.findByText(/Disconnected — retrying/)).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Execute attempt started/ })).toBeInTheDocument()
    world.failEvents = false
    await act(async () => {
      vi.advanceTimersByTime(2100)
    })
    await waitFor(() => expect(screen.queryByText(/Disconnected — retrying/)).not.toBeInTheDocument())
  })

  it('appends new events without moving the selection', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    world.run = baseRun({ status: 'running', endedAt: null })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    open('/runs/run_1?event=ev2')
    await screen.findByRole('region', { name: 'Event details' })
    world.events = [...EVENTS, event(7, { summary: 'brand new event' })]
    await act(async () => {
      vi.advanceTimersByTime(2100)
    })
    expect(await screen.findByRole('option', { name: /brand new event/ })).toBeInTheDocument()
    expect(screen.getByTestId('where')).toHaveTextContent('event=ev2')
    expect(screen.getByRole('option', { name: /bash completed \(exit 1\)/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    void user
  })

  it('treats a legacy run as having no snapshot instead of inventing one', async () => {
    const user = userEvent.setup()
    world.run = baseRun({ snapshot: undefined })
    open()
    expect(await screen.findByText('snapshot unavailable')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Policy snapshot' }))
    expect(await screen.findByText(/Snapshot unavailable. This run predates/)).toBeInTheDocument()
  })

  it('shows preserved attempts and the evidence coverage gaps', async () => {
    const user = userEvent.setup()
    open()
    expect(await screen.findByText(/replaced by repair/)).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Evidence coverage' }))
    expect(await screen.findByText(/never arrived/)).toBeInTheDocument()
    expect(screen.getByText(/1 call\(s\) with no recorded completion/)).toBeInTheDocument()
  })

  it('distinguishes the runtime-reported model from the requested model', async () => {
    world.run = baseRun({
      stages: [
        {
          ...stage('att_2', 'draft'),
          startedAt: '2026-01-01T00:00:00Z',
          requestedModel: 'provider/expected',
          observedModel: 'provider/actual',
        },
      ],
    })
    open()
    expect((await screen.findAllByText('provider/actual')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('provider/expected').length).toBeGreaterThan(0)
    expect(screen.getByText(/1 differ from request/)).toBeInTheDocument()
  })

  it('reports a run that does not exist', async () => {
    open('/runs/missing')
    expect(await screen.findByText(/Run missing was not found/)).toBeInTheDocument()
  })
})

describe('Run Inspector controls', () => {
  const waitingRun = (over: Partial<Run> = {}) =>
    baseRun({
      status: 'awaiting_review',
      endedAt: null,
      stages: [{ ...stage('att_2', 'x'), status: 'awaiting_review' }],
      control: { revision: 4, pause: 'none', requests: [] },
      ...over,
    })
  const reasonBox = () => screen.getByRole('textbox', { name: /Reason/ })

  it('disables every action for a viewer and explains why', async () => {
    world.run = waitingRun()
    open('/runs/run_1', 'viewer')
    const controls = await screen.findByRole('region', { name: 'Run controls' })
    for (const name of ['Approve and continue', 'Reject and stop', 'Pause at next boundary', 'Stop run']) {
      expect(within(controls).getByRole('button', { name })).toBeDisabled()
    }
    expect(within(controls).queryByRole('button', { name: /Resume/ })).not.toBeInTheDocument()
    expect(within(controls).getByText(/read-only access \(viewer\)/)).toBeInTheDocument()
  })

  it('records an approval with the reason, the attempt and the revision the reviewer saw', async () => {
    const user = userEvent.setup()
    world.run = waitingRun()
    open('/runs/run_1', 'reviewer')
    await screen.findByRole('region', { name: 'Run controls' })
    await user.type(reasonBox(), 'Diff looks right')
    await user.click(screen.getByRole('button', { name: 'Approve and continue' }))
    await waitFor(() => expect(world.posts).toHaveLength(1))
    expect(world.posts[0].path).toBe('/api/runs/run_1/review')
    expect(world.posts[0].body).toMatchObject({
      stage: 'execute',
      decision: 'approved',
      note: 'Diff looks right',
      attemptId: 'att_2',
      expectedRevision: 4,
    })
    expect(String((world.posts[0].body as { requestId: string }).requestId)).toMatch(/^ui-/)
  })

  it('will not send a decision without a reason', async () => {
    const user = userEvent.setup()
    world.run = waitingRun()
    open('/runs/run_1', 'reviewer')
    await screen.findByRole('region', { name: 'Run controls' })
    await user.click(screen.getByRole('button', { name: 'Approve and continue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/reason of at least 3 characters/)
    expect(world.posts).toHaveLength(0)
  })

  it('lets a reviewer request a pause, but only an owner resume', async () => {
    const user = userEvent.setup()
    world.run = baseRun({
      status: 'running',
      endedAt: null,
      control: { revision: 1, pause: 'none', requests: [] },
    })
    open('/runs/run_1', 'reviewer')
    await screen.findByRole('region', { name: 'Run controls' })
    await user.type(reasonBox(), 'Want to look at the output')
    await user.click(screen.getByRole('button', { name: 'Pause at next boundary' }))
    await waitFor(() => expect(world.posts).toHaveLength(1))
    expect(world.posts[0]).toMatchObject({
      path: '/api/runs/run_1/pause',
      body: { reason: 'Want to look at the output', expectedRevision: 1 },
    })
    cleanup()

    world.run = baseRun({
      status: 'paused',
      endedAt: null,
      control: { revision: 2, pause: 'held', requests: [] },
    })
    open('/runs/run_1', 'reviewer')
    expect(await screen.findByRole('button', { name: 'Resume' })).toBeDisabled()
    expect(screen.getByText(/Paused at a safe boundary/)).toBeInTheDocument()
    cleanup()

    world.posts = []
    open('/runs/run_1', 'owner')
    await user.type(await screen.findByRole('textbox', { name: /Reason/ }), 'Output confirmed fine')
    await user.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(world.posts[0]?.path).toBe('/api/runs/run_1/resume'))
  })

  it('shows requests that are recorded but not yet in effect, and what the runtime did not confirm', async () => {
    const request = (over: object) => ({
      requestId: 'r',
      action: 'pause',
      actor: 'bob (reviewer)',
      actorId: null,
      actorRole: 'reviewer',
      reason: 'Looking',
      expectedRevision: null,
      stage: null,
      attemptId: null,
      requestedAt: 'x',
      acknowledgedAt: 'x',
      completedAt: null,
      status: 'acknowledged',
      result: 'Pause requested. The operation already running will finish.',
      revisionBefore: 1,
      revisionAfter: 2,
      fromStatus: 'running',
      toStatus: 'pause_requested',
      ...over,
    })
    world.run = baseRun({
      status: 'pause_requested',
      endedAt: null,
      control: {
        revision: 2,
        pause: 'requested',
        requests: [
          request({}),
          request({
            requestId: 's',
            action: 'stop',
            status: 'completed',
            result: 'Stopped.',
            runtime: { acknowledged: false, unconfirmedSessions: ['ses_1'] },
          }),
        ],
      } as Run['control'],
    })
    open('/runs/run_1', 'owner')
    expect(
      await screen.findByText(
        /Pause requested. The operation already running will finish; nothing new starts/,
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('recorded, not yet in effect')).toBeInTheDocument()
    expect(screen.getByText(/did not confirm 1 session\(s\)/)).toBeInTheDocument()
  })

  it('explains a run held after a restart and what resuming will do', async () => {
    world.run = baseRun({
      status: 'recovery_required',
      endedAt: null,
      control: {
        revision: 3,
        pause: 'held',
        requests: [],
        recovery: { at: 'x', previousStatus: 'running', interruptedStages: ['execute'] },
      },
    })
    open('/runs/run_1', 'owner')
    expect(await screen.findByText(/restarted while this run was in flight/)).toBeInTheDocument()
    expect(screen.getByText(/Interrupted stage\(s\): Execute/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resume and re-run interrupted work' })).toBeEnabled()
  })

  it('offers repair authorization instead of plain approval when the binding requires it', async () => {
    world.run = waitingRun({
      escalation: { reason: 'repair_authorization', stage: 'execute', detail: 'npm test failed', at: 'x' },
    })
    open('/runs/run_1', 'reviewer')
    await screen.findByRole('region', { name: 'Run controls' })
    expect(screen.queryByRole('button', { name: 'Approve and continue' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Authorize repair attempt' })).toBeDisabled()
    cleanup()
    open('/runs/run_1', 'owner')
    expect(await screen.findByRole('button', { name: 'Authorize repair attempt' })).toBeEnabled()
  })

  it('prevents a double click from sending two requests', async () => {
    const user = userEvent.setup()
    world.run = waitingRun()
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    world.post = () => undefined
    const original = globalThis.fetch
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method === 'POST') await gate
        return (original as typeof fetch)(input, init)
      }),
    )
    open('/runs/run_1', 'reviewer')
    await screen.findByRole('region', { name: 'Run controls' })
    await user.type(reasonBox(), 'Stopping it now')
    const stop = screen.getByRole('button', { name: 'Stop run' })
    await user.click(stop)
    await user.click(stop)
    release()
    await waitFor(() => expect(world.posts.length).toBeGreaterThan(0))
    expect(world.posts).toHaveLength(1)
  })

  it('shows a conflict clearly and offers to reload instead of retrying blindly', async () => {
    const user = userEvent.setup()
    world.run = waitingRun()
    world.post = () =>
      json(
        {
          error:
            'This run changed since you loaded it (revision 5, you were looking at 4). Reload it and decide again.',
          code: 'stale_revision',
        },
        409,
      )
    open('/runs/run_1', 'reviewer')
    await screen.findByRole('region', { name: 'Run controls' })
    await user.type(reasonBox(), 'Approving this one')
    await user.click(screen.getByRole('button', { name: 'Approve and continue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/revision 5, you were looking at 4/)
    const before = world.requests.filter((r) => r === '/api/runs/run_1').length
    await user.click(screen.getByRole('button', { name: 'Reload the run' }))
    await waitFor(() =>
      expect(world.requests.filter((r) => r === '/api/runs/run_1').length).toBeGreaterThan(before),
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('offers nothing to act on once the run has finished', async () => {
    open()
    await screen.findByRole('heading', { name: 'Fix the cart total' })
    expect(screen.queryByRole('region', { name: 'Run controls' })).not.toBeInTheDocument()
  })

  it('shows where the effort of a run went: stages chosen, tokens, each attempt and review round', async () => {
    const user = userEvent.setup()
    open()
    await user.click(await screen.findByRole('tab', { name: 'Usage and ledger' }))
    const ledger = await screen.findByTestId('ledger')
    expect(within(ledger).getByText(/Stages run:/)).toBeInTheDocument()
    expect(within(ledger).getByText(/not needed: plan, implement/)).toBeInTheDocument()
    expect(within(ledger).getByText('Tokens', { selector: 'dt' }).nextSibling).toHaveTextContent('1,500')
    expect(within(ledger).getByText('Rework share').nextSibling).toHaveTextContent('20%')
    expect(within(ledger).getByText('research attempt 1 (initial): passed')).toBeInTheDocument()
    expect(within(ledger).getByText('0 blocking, 1 minor')).toBeInTheDocument()
  })
})
