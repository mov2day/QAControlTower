import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const E2E_ROOT = join(tmpdir(), 'ct-e2e')
export const E2E_DATA_FILE = join(E2E_ROOT, 'tower.db')
export const E2E_REPOSITORIES = join(E2E_ROOT, 'repos')
export const E2E_REPO = join(E2E_REPOSITORIES, 'governed-shop')
export const E2E_SKILL = 'cart-domain'
/** A second repository, governed with Claude Code in the runtime screens test. */
export const E2E_CLAUDE_REPO = join(E2E_REPOSITORIES, 'claude-shop')

/** Rebuilds a throwaway governed repo and wipes Tower state, before the API starts. */
export function buildFixture() {
  rmSync(E2E_ROOT, { recursive: true, force: true })
  mkdirSync(join(E2E_REPO, 'src'), { recursive: true })
  mkdirSync(join(E2E_REPO, '.opencode', 'skills', E2E_SKILL), { recursive: true })

  writeFileSync(
    join(E2E_REPO, 'src', 'cart.js'),
    'export function total(items) {\n  return items.reduce((sum, item) => sum + item.price, 0)\n}\n',
  )
  writeFileSync(
    join(E2E_REPO, '.opencode', 'skills', E2E_SKILL, 'SKILL.md'),
    `---\nname: ${E2E_SKILL}\ndescription: Cart pricing rules for the governed shop.\n---\n\nTotals are the sum of line prices.\n`,
  )

  writeFileSync(join(E2E_REPO, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }))

  const git = (...args: string[]) => execFileSync('git', args, { cwd: E2E_REPO, stdio: 'ignore' })
  git('init', '-q')
  git('config', 'user.email', 'e2e@example.test')
  git('config', 'user.name', 'E2E')
  git('add', '-A')
  git('commit', '-qm', 'baseline')

  mkdirSync(join(E2E_CLAUDE_REPO, 'src'), { recursive: true })
  writeFileSync(join(E2E_CLAUDE_REPO, 'src', 'add.js'), 'export const add = (a, b) => a + b\n')
  execFileSync('git', ['init', '-q'], { cwd: E2E_CLAUDE_REPO, stdio: 'ignore' })
}

export const E2E_INSPECTOR_RUN = 'run_e2e_inspector'

/**
 * A finished-looking run with two attempts, a denied edit, a failing command and a call that never
 * completed, created straight in the database before the Tower starts. No model is involved.
 */
export async function seedInspectorRun() {
  const [{ SqliteTowerStore }, { createInspector }, { FakeProducer }, { appendAudit }] = await Promise.all([
    import('../server/sqlite-store'),
    import('../server/inspector'),
    import('../server/testing/fake-producer'),
    import('../server/audit'),
  ])
  const stage = (attemptId: string, output: string, status: string) => ({
    stage: 'execute',
    agentId: 'executer',
    status,
    sessionId: 'ses_e2e',
    attemptId,
    startedAt: '2026-01-01T00:00:00Z',
    endedAt: '2026-01-01T00:05:00Z',
    output,
    diff: '',
    denials: [],
    commands: [{ command: 'npm test', exit: 1, output: '' }],
    flags: [],
    autoReviews: [],
    review: null,
    error: null,
  })
  const state = { bindings: [], runs: [], audit: [], settings: { repositoryRoots: [E2E_REPOSITORIES] } }
  const store = new SqliteTowerStore(E2E_DATA_FILE, () => state as never)
  await store.load()
  await store.update((s: any) => {
    s.runs.unshift({
      id: E2E_INSPECTOR_RUN,
      bindingId: 'bnd_e2e_seed',
      repositoryPath: E2E_REPO,
      repositoryName: 'seeded-shop',
      policyVersion: 3,
      task: 'Make the cart total ignore expired coupons',
      status: 'awaiting_review',
      startedAt: '2026-01-01T00:00:00Z',
      endedAt: null,
      stages: [stage('att_e2e_2', 'second attempt output', 'awaiting_review')],
      attempts: [
        {
          id: 'att_e2e_1',
          stage: stage('att_e2e_1', 'first attempt output', 'passed'),
          ordinal: 1,
          cause: 'initial',
          previousAttemptId: null,
          supersededBy: 'repair',
          archivedAt: '2026-01-01T00:03:00Z',
        },
      ],
      repairs: [],
      escalation: null,
      control: { revision: 0, pause: 'none', requests: [] },
      memory: { ids: ['mem_e2e_approved'], hash: 'beef'.repeat(16) },
      snapshot: {
        schema: 1,
        hash: 'c0ffee'.repeat(10) + 'abcd',
        capturedAt: '2026-01-01T00:00:00Z',
        bindingId: 'bnd_e2e_seed',
        policyVersion: 3,
        compilerVersion: 9,
        deployedAt: '2026-01-01T00:00:00Z',
        instructions: [{ agentId: 'executer', hash: 'd'.repeat(64) }],
        skills: [],
        verificationOk: true,
        orgPolicyHash: '',
        configHash: null,
        defaultModel: null,
        agents: [],
        pipeline: [],
        budgets: { maxRunMinutes: 5, maxRepairAttempts: 2 },
      },
    })
    appendAudit(s, {
      kind: 'system',
      title: 'Run accepted',
      detail: 'seeded',
      bindingId: 'bnd_e2e_seed',
      runId: E2E_INSPECTOR_RUN,
      stage: null,
      policyVersion: 3,
      ruleId: null,
      actor: 'seed (admin)',
    })
  })
  const inspector = createInspector(store.database)
  inspector.links.link({
    sessionId: 'ses_e2e',
    bindingId: 'bnd_e2e_seed',
    runId: E2E_INSPECTOR_RUN,
    attemptId: 'att_e2e_2',
    stage: 'execute',
    agentId: 'executer',
    parentSessionId: null,
    source: 'tower',
  })
  const producer = new FakeProducer({ sessionId: 'ses_e2e', agentId: 'executer' })
  inspector.trace.ingest('bnd_e2e_seed', producer.batch(producer.scenario()))
  // One approved entry the seeded run was shown, so the Inspector can resolve it.
  const { RepoMemory } = await import('../server/repo-memory')
  const memory = new RepoMemory(store.database)
  const [entry] = memory.propose('bnd_e2e_seed', [{ kind: 'command', content: '`pnpm test` ran successfully (exit 0).' }])
  store.database.prepare('UPDATE repo_memory SET id = ?, status = ? WHERE id = ?').run('mem_e2e_approved', 'approved', entry.id)
  store.close()
}

if (process.argv[1]?.endsWith('fixture.ts')) {
  buildFixture()
  await seedInspectorRun()
}
