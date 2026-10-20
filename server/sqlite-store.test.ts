// @vitest-environment node
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Binding, Run, TowerState } from '../src/types.js'
import { appendAudit, verifyAuditChain } from './audit.js'
import { SqliteTowerStore } from './sqlite-store.js'

const seed = (): TowerState => ({
  bindings: [],
  runs: [],
  audit: [],
  settings: { repositoryRoots: ['/seed'] },
})
const binding = (id: string) => ({ id, repositoryName: id }) as Binding
const run = (id: string) => ({ id, status: 'running' }) as unknown as Run

const tempDb = async () => join(await mkdtemp(join(tmpdir(), 'ct-sqlite-')), 'tower.db')

describe('SqliteTowerStore', () => {
  it('persists mutations across a reopen and keeps newest-first order', async () => {
    const file = await tempDb()
    const first = new SqliteTowerStore(file, seed)
    await first.load()
    await first.update((state) => {
      state.bindings.unshift(binding('a'))
      state.runs.unshift(run('r1'))
    })
    await first.update((state) => {
      state.bindings.unshift(binding('b'))
      state.runs.unshift(run('r2'))
      appendAudit(state, {
        kind: 'system',
        title: 't',
        detail: '',
        bindingId: null,
        runId: null,
        stage: null,
        policyVersion: null,
        ruleId: null,
      })
    })
    first.close()

    const second = new SqliteTowerStore(file, seed)
    const state = await second.load()
    expect(state.bindings.map((b) => b.id)).toEqual(['b', 'a'])
    expect(state.runs.map((r) => r.id)).toEqual(['r2', 'r1'])
    expect(state.settings.repositoryRoots).toEqual(['/seed'])
    expect(verifyAuditChain(state.audit).ok).toBe(true)
    second.close()
  })

  it('writes updates and deletions as row changes', async () => {
    const file = await tempDb()
    const store = new SqliteTowerStore(file, seed)
    await store.load()
    await store.update((state) => {
      state.runs.unshift(run('r1'), run('r2'))
    })
    await store.update((state) => {
      state.runs.find((r) => r.id === 'r1')!.status = 'passed'
      state.runs = state.runs.filter((r) => r.id !== 'r2')
    })
    store.close()

    const reopened = new SqliteTowerStore(file, seed)
    const state = await reopened.load()
    expect(state.runs).toEqual([{ id: 'r1', status: 'passed' }])
    reopened.close()
  })

  it('serves paged audit reads from the database', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    await store.update((state) => {
      for (let i = 0; i < 10; i++) {
        appendAudit(state, {
          kind: 'system',
          title: `e${i}`,
          detail: '',
          bindingId: null,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: null,
        })
      }
    })
    expect(store.auditPage(3).map((e) => e.title)).toEqual(['e9', 'e8', 'e7'])
    expect(store.auditPage(3, 8).map((e) => e.title)).toEqual(['e1', 'e0'])
    store.close()
  })

  it('imports a previous JSON state once, when the database is new', async () => {
    const file = await tempDb()
    const legacy = join(file, '..', 'tower.json')
    await writeFile(
      legacy,
      JSON.stringify({ ...seed(), bindings: [binding('old')], settings: { repositoryRoots: ['/legacy'] } }),
    )
    const first = new SqliteTowerStore(file, seed, legacy)
    expect((await first.load()).bindings.map((b) => b.id)).toEqual(['old'])
    await first.update((state) => {
      state.bindings.length = 0
    })
    first.close()

    // The JSON file must not resurrect deleted data on the next start.
    const second = new SqliteTowerStore(file, seed, legacy)
    const state = await second.load()
    expect(state.bindings).toEqual([])
    expect(state.settings.repositoryRoots).toEqual(['/legacy'])
    second.close()
  })

  it('serialises concurrent updates', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        store.update((state) => {
          state.runs.unshift(run(`r${i}`))
        }),
      ),
    )
    expect(store.get().runs).toHaveLength(25)
    store.close()
  })
})
