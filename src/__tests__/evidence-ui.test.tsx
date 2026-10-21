import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RunInspector } from '../components/inspector/RunInspector'
import { buildManifest } from '../lib/manifest'
import type { ArtifactView, FailureRecord, IngestionReceipt, Role, Run, TestResult } from '../types'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

const run = {
  id: 'run_1',
  bindingId: 'bnd_1',
  repositoryPath: '/r',
  repositoryName: 'shop',
  policyVersion: 1,
  task: 'Fix the cart',
  status: 'passed',
  stages: [
    {
      stage: 'execute',
      agentId: 'executer',
      status: 'passed',
      sessionId: null,
      attemptId: 'att_2',
      startedAt: null,
      endedAt: null,
      output: '',
      diff: '',
      denials: [],
      commands: [],
      flags: [],
      review: null,
      error: null,
    },
  ],
  repairs: [],
  escalation: null,
  startedAt: '2026-01-01T00:00:00Z',
  endedAt: '2026-01-01T00:10:00Z',
} as unknown as Run

const result = (id: string, over: Partial<TestResult> = {}): TestResult => ({
  id,
  executionId: 'exe_1',
  runId: 'run_1',
  attemptId: 'att_2',
  suite: 'cart',
  name: 'discount',
  file: null,
  project: 'api',
  browser: null,
  parameters: null,
  identity: 'id1',
  retry: 0,
  status: 'failed',
  durationMs: 9,
  errorMessage: 'expect(90).toBe(95)',
  errorStack: null,
  errorKind: 'assertion',
  stdout: null,
  attachments: [],
  ...over,
})

const failure = (id: string, over: Partial<FailureRecord> = {}): FailureRecord => ({
  id,
  runId: 'run_1',
  attemptId: 'att_2',
  category: 'test_assertion',
  severity: 'high',
  fingerprint: 'fp1',
  fingerprintVersion: 1,
  title: 'cart › discount [api]',
  observation: 'The test failed on all 3 tries: expect(90).toBe(95)',
  inference: null,
  source: 'test',
  executionId: 'exe_1',
  resultId: 'tr_1',
  eventId: null,
  resolution: 'open',
  resolvedBy: null,
  refinedBy: null,
  at: 'x',
  ...over,
})

const artifact = (id: string, over: Partial<ArtifactView> = {}): ArtifactView => ({
  id,
  bindingId: 'bnd_1',
  runId: 'run_1',
  attemptId: 'att_2',
  executionId: 'exe_1',
  testResultId: 'tr_1',
  name: 'shot.png',
  mime: 'image/png',
  size: 2048,
  sha256: 'a'.repeat(64),
  originalSha256: null,
  origin: 'inline',
  redaction: { applied: false, markers: 0, policy: 1 },
  availability: 'available',
  createdAt: 'x',
  createdBy: 'dana',
  retainUntil: null,
  expiredAt: null,
  integrity: 'intact',
  ...over,
})

interface World {
  failures: FailureRecord[]
  results: TestResult[]
  artifacts: ArtifactView[]
  receipts: IngestionReceipt[]
  requests: string[]
  posts: { path: string; body: unknown }[]
  importResponse?: Response
  blobs: Record<string, string>
}
let world: World

beforeEach(() => {
  world = { failures: [], results: [], artifacts: [], receipts: [], requests: [], posts: [], blobs: {} }
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input).replace(/^https?:\/\/[^/]+/, '')
      world.requests.push(path)
      const url = new URL(path, 'http://x')
      const p = url.pathname
      if (init?.method === 'POST') {
        const body =
          init.body instanceof File || typeof init.body !== 'string' ? { file: true } : JSON.parse(init.body)
        world.posts.push({ path: p, body })
        if (p.endsWith('/artifacts')) return json(artifact('art_new', { name: 'trace.zip' }), 201)
        if (p.endsWith('/ingestion-credentials'))
          return json(
            {
              id: 'cred_1',
              label: 'ci',
              runId: 'run_1',
              attemptId: null,
              createdBy: 'x',
              createdAt: 'x',
              expiresAt: '2026-01-01T01:00:00Z',
              revokedAt: null,
              token: 'ctp_secret_token',
            },
            201,
          )
        return (
          world.importResponse ??
          json({ receipt: { id: 'r1', accepted: 3, outcome: 'accepted' }, execution: {}, replay: false }, 201)
        )
      }
      if (p === '/api/runs/run_1')
        return json({
          run,
          inspector: true,
          events: 0,
          coverage: {
            total: 0,
            firstSeq: null,
            lastSeq: null,
            byCategory: {},
            incompleteCalls: [],
            unresolved: 0,
            producers: [],
            caveats: [],
          },
          storage: { durable: true, degraded: false, lastError: null, lastErrorAt: null },
        })
      if (p === '/api/runs/run_1/events') return json({ events: [], nextAfter: null, hasMore: false })
      if (p === '/api/runs/run_1/attempts') return json({ attempts: [], current: run.stages })
      if (p === '/api/audit') return json({ events: [], nextCursor: null, total: 0 })
      if (p === '/api/runs/run_1/failures')
        return json({ failures: world.failures, reach: { fp1: { runs: 3, occurrences: 5 } } })
      if (p === '/api/runs/run_1/tests')
        return json({
          executions: world.results.length
            ? [
                {
                  id: 'exe_1',
                  runId: 'run_1',
                  attemptId: 'att_2',
                  framework: 'playwright',
                  format: 'playwright',
                  formatVersion: '1.63.0',
                  parserVersion: '1',
                  source: 'manual',
                  importedBy: 'dana (owner)',
                  importedAt: '2026-01-02T00:00:00Z',
                  receiptId: 'r1',
                  counts: {
                    total: world.results.length,
                    passed: 1,
                    failed: 2,
                    skipped: 0,
                    errored: 0,
                    timedOut: 0,
                    interrupted: 0,
                  },
                },
              ]
            : [],
          results: world.results,
          hasMore: false,
        })
      if (p === '/api/runs/run_1/artifacts') return json({ artifacts: world.artifacts })
      if (p === '/api/runs/run_1/ingestions') return json({ receipts: world.receipts })
      if (p === '/api/runs/run_1/ingestion-credentials') return json({ credentials: [] })
      const content = /^\/api\/artifacts\/([^/]+)\/content$/.exec(p)
      if (content) return new Response(world.blobs[content[1]] ?? 'x', { status: 200 })
      return json({ error: 'no stub' }, 404)
    }),
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const open = async (role: Role = 'owner', section = 'Failures') => {
  const user = userEvent.setup()
  render(
    <MemoryRouter initialEntries={['/runs/run_1']}>
      <Routes>
        <Route path="/runs/:runId" element={<RunInspector role={role} />} />
      </Routes>
    </MemoryRouter>,
  )
  await user.click(await screen.findByRole('tab', { name: 'Test evidence' }))
  if (section !== 'Failures') await user.click(screen.getByRole('tab', { name: section }))
  return user
}

describe('failures view', () => {
  it('separates what was observed from what is inferred, and never calls an unclear failure a defect', async () => {
    world.failures = [
      failure('f1'),
      failure('f2', {
        category: 'test_environment',
        title: 'cart › refused',
        observation: 'The test failed: connect ECONNREFUSED',
        inference: 'Matches a connectivity pattern. That is a reading of the message, not a diagnosis.',
        fingerprint: 'fp2',
      }),
      failure('f3', {
        category: 'unknown',
        title: 'cart › times out',
        observation: 'The test timed out',
        fingerprint: 'fp3',
      }),
      failure('f4', {
        category: 'agent_execution',
        source: 'command',
        title: '"npm test" exited with code 1',
        observation:
          'The command exited non-zero. That is an execution failure; no test report has classified it.',
        fingerprint: 'fp4',
      }),
    ]
    await open()
    const assertion = await screen.findByRole('region', { name: 'Test assertion' })
    expect(within(assertion).getByText(/failed on all 3 tries/)).toBeInTheDocument()
    expect(within(assertion).getByText(/seen in 3 runs of this repository \(5 times\)/)).toBeInTheDocument()
    expect(within(assertion).queryByText('Inferred')).not.toBeInTheDocument()
    const environment = screen.getByRole('region', { name: 'Test environment' })
    expect(within(environment).getByText('Inferred')).toBeInTheDocument()
    expect(within(environment).getByText(/not a diagnosis/)).toBeInTheDocument()
    expect(
      within(screen.getByRole('region', { name: 'Unclassified' })).getByText(/does not guess/),
    ).toBeInTheDocument()
    expect(
      within(screen.getByRole('region', { name: 'Agent execution' })).getByText(/execution failure/),
    ).toBeInTheDocument()
  })

  it('shows resolution only as far as the evidence and reviews support', async () => {
    world.failures = [
      failure('f1', {
        resolution: 'verified_pending_review',
        resolvedBy: { attemptId: 'att_3', resultId: 'tr_9' },
      }),
      failure('f2', {
        resolution: 'resolved',
        fingerprint: 'fp2',
        resolvedBy: { attemptId: 'att_3', resultId: 'tr_9' },
      }),
      failure('f3', { fingerprint: 'fp3' }),
    ]
    await open()
    expect(await screen.findByText('passed later, awaiting required review')).toBeInTheDocument()
    expect(screen.getByText('resolved by later verification')).toBeInTheDocument()
    expect(screen.getByText('open')).toBeInTheDocument()
  })

  it('says an empty list reflects what was captured, not a guarantee', async () => {
    await open()
    expect(await screen.findByText(/not a guarantee/)).toBeInTheDocument()
  })
})

describe('test results view', () => {
  it('groups retries, flags a pass on retry and lists missing attachments with their reason', async () => {
    world.results = [
      result('tr_1', { name: 'flaky', retry: 0 }),
      result('tr_2', { name: 'flaky', retry: 1, status: 'passed', errorMessage: null }),
      result('tr_3', {
        name: 'shots',
        identity: 'id2',
        attachments: [
          { name: 'screenshot', contentType: 'image/png', role: null, artifactId: 'art_1', missing: null },
          {
            name: 'trace',
            contentType: null,
            role: null,
            artifactId: null,
            missing: 'The report names out/trace.zip, but no file was supplied for it.',
          },
        ],
      }),
    ]
    world.artifacts = [artifact('art_1')]
    const user = await open('owner', 'Test results')
    expect(await screen.findByText(/passed on retry 1/)).toBeInTheDocument()
    expect(screen.getByText(/2 tries/)).toBeInTheDocument()
    expect(screen.getByText('missing')).toBeInTheDocument()
    expect(screen.getByText(/no file was supplied/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'screenshot' }))
    expect(await screen.findByRole('tab', { name: 'Artifacts', selected: true })).toBeInTheDocument()
    expect(await screen.findByRole('img', { name: 'shot.png' })).toBeInTheDocument()
  })

  it('explains that a passing command is not test evidence when nothing was imported', async () => {
    await open('owner', 'Test results')
    expect(await screen.findByText(/A passing command is not test evidence/)).toBeInTheDocument()
  })

  it('filters to failing results on the server', async () => {
    world.results = [result('tr_1')]
    const user = await open('owner', 'Test results')
    await screen.findByText(/discount/)
    await user.click(screen.getByLabelText('Only failing results'))
    await waitFor(() =>
      expect(world.requests.some((r) => r.includes('/tests') && r.includes('failing=1'))).toBe(true),
    )
  })
})

describe('artifacts view', () => {
  it('previews images and shows text as text, never as markup', async () => {
    world.artifacts = [
      artifact('art_img'),
      artifact('art_txt', {
        name: 'log.txt',
        mime: 'text/plain',
        sha256: 'b'.repeat(64),
        redaction: { applied: true, markers: 2, policy: 1 },
        originalSha256: 'c'.repeat(64),
      }),
    ]
    world.blobs.art_txt = '<script>alert(1)</script> hello'
    const user = await open('viewer', 'Artifacts')
    expect(await screen.findByText(/2 value\(s\) redacted/)).toBeInTheDocument()
    expect(screen.getByText(/sent as/)).toBeInTheDocument()
    const rows = screen.getAllByRole('row')
    await user.click(within(rows[2]).getByRole('button', { name: 'View' }))
    const pre = await screen.findByText(/hello/)
    expect(pre.tagName).toBe('PRE')
    expect(pre.textContent).toContain('<script>alert(1)</script>')
    expect(document.querySelector('script')).toBeNull()
  })

  it('refuses to offer content whose bytes changed on disk', async () => {
    world.artifacts = [
      artifact('art_bad', { integrity: 'mismatch' }),
      artifact('art_gone', { name: 'old.png', availability: 'expired', integrity: 'not_kept' }),
    ]
    await open('viewer', 'Artifacts')
    expect(await screen.findByText('changed on disk')).toBeInTheDocument()
    expect(screen.getByText('expired')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'View' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Download' })).not.toBeInTheDocument()
  })
})

describe('imports view', () => {
  const receipt = (over: Partial<IngestionReceipt> = {}): IngestionReceipt => ({
    id: 'r1',
    runId: 'run_1',
    attemptId: 'att_2',
    format: 'playwright',
    producer: 'dana (owner)',
    idempotencyKey: 'k',
    payloadHash: 'h',
    parserVersion: '1',
    outcome: 'accepted',
    reason: null,
    accepted: 26,
    rejected: 0,
    executionId: 'exe_1',
    receivedAt: '2026-01-02T00:00:00Z',
    warnings: [],
    context: {
      runStatus: 'passed',
      runEnded: true,
      reviewsAtReceipt: [{ stage: 'execute', autoReview: 'pass', human: 'approved' }],
    },
    ...over,
  })

  it('marks evidence that arrived after the run finished or was reviewed', async () => {
    world.receipts = [
      receipt(),
      receipt({
        id: 'r2',
        outcome: 'rejected',
        reason: 'Invalid JUnit XML: DOCTYPE and entity declarations are not allowed',
        accepted: 0,
        context: { runStatus: 'running', runEnded: false, reviewsAtReceipt: [] },
      }),
    ]
    await open('owner', 'Imports')
    expect(await screen.findByText(/arrived late \(run was passed\)/)).toBeInTheDocument()
    expect(screen.getByText(/DOCTYPE and entity declarations/)).toBeInTheDocument()
    expect(screen.getAllByText('rejected').length).toBeGreaterThan(0)
  })

  it('offers import and credentials only to those allowed, and says why not', async () => {
    await open('reviewer', 'Imports')
    expect(
      await screen.findByText(/needs the owner or admin role \(reviewer can read them\)/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('form', { name: 'Import test results' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'CI credentials' })).not.toBeInTheDocument()
  })

  it('uploads attachments first and matches them to the report by file name', async () => {
    const user = await open('owner', 'Imports')
    const form = await screen.findByRole('form', { name: 'Import test results' })
    const report = new File(
      [
        JSON.stringify({
          config: {},
          suites: [
            {
              results: [
                {
                  attachments: [
                    { name: 'trace', path: '/ci/out/trace.zip' },
                    { name: 'gone', path: '/ci/out/missing.png' },
                  ],
                },
              ],
            },
          ],
        }),
      ],
      'report.json',
      { type: 'application/json' },
    )
    await user.upload(within(form).getByLabelText('Report file'), report)
    await user.upload(
      within(form).getByLabelText(/Attachments/),
      new File(['PK'], 'trace.zip', { type: 'application/zip' }),
    )
    await user.click(within(form).getByRole('button', { name: 'Import' }))
    expect(
      await screen.findByText(
        /Imported 3 result\(s\)\. 1 attachment path\(s\) in the report had no matching upload/,
      ),
    ).toBeInTheDocument()
    const post = world.posts.find((p) => p.path.endsWith('/ingestions'))!.body as {
      format: string
      manifest: { path: string; artifactId: string }[]
    }
    expect(post.format).toBe('playwright')
    expect(post.manifest).toEqual([{ path: '/ci/out/trace.zip', artifactId: 'art_new' }])
  })

  it('shows the Tower’s reason when a report is rejected', async () => {
    world.importResponse = json(
      { error: 'Unsupported Playwright report: expected the JSON reporter output', receipt: null },
      422,
    )
    const user = await open('owner', 'Imports')
    const form = await screen.findByRole('form', { name: 'Import test results' })
    await user.upload(within(form).getByLabelText('Report file'), new File(['{"hello":1}'], 'r.json'))
    await user.click(within(form).getByRole('button', { name: 'Import' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Unsupported Playwright report/)
  })

  it('refuses a file that is not JSON before sending anything', async () => {
    const user = await open('owner', 'Imports')
    const form = await screen.findByRole('form', { name: 'Import test results' })
    await user.upload(within(form).getByLabelText('Report file'), new File(['not json'], 'r.json'))
    await user.click(within(form).getByRole('button', { name: 'Import' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/not valid JSON/)
    expect(world.posts.filter((p) => p.path.endsWith('/ingestions'))).toHaveLength(0)
  })

  it('shows a CI credential exactly once', async () => {
    const user = await open('admin', 'Imports')
    const form = await screen.findByRole('form', { name: 'Issue a CI credential' })
    await user.type(within(form).getByLabelText('Label'), 'ci-playwright')
    await user.type(within(form).getByLabelText('Reason'), 'Pipeline needs to upload')
    await user.click(within(form).getByRole('button', { name: 'Issue credential' }))
    expect(await screen.findByText('ctp_secret_token')).toBeInTheDocument()
    expect(screen.getByText(/shown once/)).toBeInTheDocument()
  })
})

describe('manifest matching', () => {
  it('maps report paths to uploads by file name and lists what is still missing', () => {
    const report = {
      suites: [
        {
          attachments: [
            { path: 'C:\\ci\\out\\a.png' },
            { path: '/x/b.zip' },
            { name: 'inline', body: 'abc' },
          ],
        },
      ],
      deep: { path: '/x/c.log' },
    }
    const { manifest, unmatched } = buildManifest(report, [
      { name: 'a.png', artifactId: 'art_a' },
      { name: 'c.log', artifactId: 'art_c' },
    ])
    expect(manifest).toEqual([
      { path: 'C:\\ci\\out\\a.png', artifactId: 'art_a' },
      { path: '/x/c.log', artifactId: 'art_c' },
    ])
    expect(unmatched).toEqual(['/x/b.zip'])
    expect(buildManifest('not an object', []).manifest).toEqual([])
  })
})
