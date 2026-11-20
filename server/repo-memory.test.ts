// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { Run, TowerState } from '../src/types.js'
import { RepoMemory, deriveProposals, memorySection } from './repo-memory.js'
import { composeStageContext } from './run-logic.js'
import { SqliteTowerStore } from './sqlite-store.js'

const seed = (): TowerState => ({ bindings: [], runs: [], audit: [], settings: { repositoryRoots: [] } })
const setup = async () => {
  const store = new SqliteTowerStore(':memory:', seed)
  await store.load()
  return { db: store.database, memory: new RepoMemory(store.database) }
}

describe('repo memory', () => {
  it('stores proposals as proposed, deduplicates, and redacts', async () => {
    const { memory } = await setup()
    const first = memory.propose('b1', [
      { kind: 'note', content: 'use pnpm test' },
      { kind: 'note', content: 'Use PNPM test' },
    ])
    expect(first).toHaveLength(1)
    expect(first[0].status).toBe('proposed')
    expect(memory.approved('b1')).toHaveLength(0)
  })

  it('only approved, unexpired entries are returned for prompts', async () => {
    const { memory } = await setup()
    const [entry] = memory.propose('b1', [
      { kind: 'command', content: '`pnpm test` ran successfully (exit 0).' },
    ])
    expect(memory.decide('b1', entry.id, 'approved', 'owner')?.status).toBe('approved')
    expect(memory.approved('b1')).toHaveLength(1)
    expect(memory.approved('b2')).toHaveLength(0)
    expect(memory.approved('b1', new Date(Date.now() + 200 * 86_400_000))).toHaveLength(0)
    expect(memory.decide('b2', entry.id, 'rejected', 'x')).toBeNull()
  })

  it("finds flaky tests across a binding's runs", async () => {
    const { db, memory } = await setup()
    db.prepare('INSERT INTO runs (id, json) VALUES (?, ?)').run(
      'r1',
      JSON.stringify({ id: 'r1', bindingId: 'b1' }),
    )
    db.prepare('INSERT INTO runs (id, json) VALUES (?, ?)').run(
      'r2',
      JSON.stringify({ id: 'r2', bindingId: 'b1' }),
    )
    const insert = db.prepare(
      `INSERT INTO test_results (id, execution_id, run_id, attempt_id, suite, name, file, project, browser, parameters, identity, retry, status, error_kind, attachments, ordinal)
       VALUES (?, 'e', ?, NULL, 's', 'n', 'f', 'p', 'b', '{}', ?, 0, ?, 'none', '[]', 0)`,
    )
    insert.run('t1', 'r1', 'login works', 'passed')
    insert.run('t2', 'r2', 'login works', 'failed')
    insert.run('t3', 'r1', 'stable', 'passed')
    expect(memory.flakyTests('b1').map((entry) => entry.identity)).toEqual(['login works'])
    expect(
      deriveProposals(
        'r2',
        [
          { command: 'pnpm test', exit: 0 },
          { command: 'ls', exit: 0 },
        ],
        memory,
        'b1',
      ).map((p) => p.kind),
    ).toEqual(['command', 'flaky_test'])
  })

  it('adds approved memory to the prompt and leaves it out otherwise', () => {
    const run = { task: 'fix it', stages: [], repairs: [], attempts: [] } as unknown as Run
    expect(composeStageContext(run, 'research', 2).prompt).not.toContain('Repo memory')
    const section = memorySection([
      {
        id: 'm',
        bindingId: 'b',
        kind: 'command',
        content: 'pnpm test',
        sourceRunId: null,
        evidenceRef: null,
        status: 'approved',
        createdAt: '',
        expiresAt: null,
        decidedBy: null,
      },
    ])
    const prompt = composeStageContext(run, 'research', 2, 48_000, section!.text).prompt
    expect(prompt).toContain('Repo memory')
    expect(prompt).toContain('pnpm test')
  })

  it('purges expired entries, summarises per binding and resolves ids', async () => {
    const { memory } = await setup()
    const [a] = memory.propose('b1', [{ kind: 'note', content: 'old' }], new Date('2020-01-01'))
    memory.propose('b1', [{ kind: 'note', content: 'fresh' }])
    memory.propose('b2', [{ kind: 'note', content: 'other' }])
    expect(memory.summary().b1.proposed).toBe(2)
    expect(memory.byIds('b1', [a.id])).toHaveLength(1)
    expect(memory.byIds('b2', [a.id])).toHaveLength(0)
    expect(memory.purgeExpired()).toBe(1)
    expect(memory.list('b1')).toHaveLength(1)
  })
})
