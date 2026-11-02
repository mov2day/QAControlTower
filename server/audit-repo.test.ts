// @vitest-environment node
import { mkdtemp } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Run, TowerState } from '../src/types.js'
import { AUDIT_CAP, appendAudit } from './audit.js'
import { AuditRepository } from './audit-repo.js'
import { MIGRATIONS } from './migrations.js'
import { SqliteTowerStore } from './sqlite-store.js'
import { StorageError } from './store.js'

const seed = (): TowerState => ({ bindings: [], runs: [], audit: [], settings: { repositoryRoots: [] } })
const tempDb = async () => join(await mkdtemp(join(tmpdir(), 'ct-audit-')), 'tower.db')
const entry = (title: string, extra: Partial<Parameters<typeof appendAudit>[1]> = {}) => ({
  kind: 'system' as const,
  title,
  detail: `detail of ${title}`,
  bindingId: null,
  runId: null,
  stage: null,
  policyVersion: null,
  ruleId: null,
  actor: 'tester',
  ...extra,
})

describe('durable audit', () => {
  it('filters using only the recorded run launch context, keeping unrelated events unknown', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    const insert = store.database.prepare('INSERT INTO runs (id, json) VALUES (?, ?)')
    insert.run(
      'run_codex',
      JSON.stringify({ id: 'run_codex', launch: { runtime: 'codex', launchPath: 'tower' } }),
    )
    insert.run(
      'run_manual',
      JSON.stringify({ id: 'run_manual', launch: { runtime: 'opencode', launchPath: 'manual' } }),
    )
    insert.run('run_old', JSON.stringify({ id: 'run_old' }))
    await store.update((state) => {
      appendAudit(state, entry('codex', { runId: 'run_codex' }))
      appendAudit(state, entry('manual', { runId: 'run_manual' }))
      appendAudit(state, entry('old', { runId: 'run_old' }))
      appendAudit(state, entry('publish', { bindingId: 'codex-binding' }))
    })
    const repo = new AuditRepository(store.database)
    expect(repo.query({ runtime: 'codex', launchPath: 'tower' }).events.map((event) => event.title)).toEqual([
      'codex',
    ])
    expect(
      repo.query({ runtime: 'opencode', launchPath: 'manual' }).events.map((event) => event.title),
    ).toEqual(['manual'])
    expect(
      repo.query({ runtime: 'unknown', launchPath: 'unknown' }).events.map((event) => event.title),
    ).toEqual(['publish', 'old'])
    expect(repo.count({ runtime: 'codex', launchPath: 'manual' })).toBe(0)
    store.close()
  })

  it('retains, filters and verifies runtime audit events', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    await store.update((state) => {
      appendAudit(state, entry('runtime blocked', { kind: 'runtime-version', bindingId: 'b1' }))
      appendAudit(state, entry('trust changed', { kind: 'trust-change', bindingId: 'b1' }))
      appendAudit(state, entry('model differs', { kind: 'model-mismatch', bindingId: 'b1' }))
    })
    const repo = new AuditRepository(store.database)
    expect(repo.query({ kind: 'runtime-version' }).events.map((event) => event.title)).toEqual([
      'runtime blocked',
    ])
    expect(repo.query({ kind: 'trust-change' }).events.map((event) => event.title)).toEqual(['trust changed'])
    expect(repo.query({ kind: 'model-mismatch' }).events.map((event) => event.title)).toEqual([
      'model differs',
    ])
    expect(repo.verify()).toMatchObject({ ok: true, checked: 3 })
    store.close()
  })

  it('keeps more than the in-memory window and still verifies after a restart', async () => {
    const file = await tempDb()
    const first = new SqliteTowerStore(file, seed)
    await first.load()
    const total = AUDIT_CAP + 250
    await first.update((state) => {
      for (let i = 0; i < total; i++) appendAudit(state, entry(`e${i}`, { runId: i % 2 ? 'run_a' : 'run_b' }))
    })
    expect(first.get().audit).toHaveLength(AUDIT_CAP)
    first.close()

    const second = new SqliteTowerStore(file, seed)
    const state = await second.load()
    expect(state.audit).toHaveLength(AUDIT_CAP)
    expect(second.auditTotal()).toBe(total)
    const repo = new AuditRepository(second.database)
    expect(repo.count()).toBe(total)
    expect(repo.count({ runId: 'run_a' })).toBe(total / 2)
    const verified = repo.verify()
    expect(verified).toMatchObject({ ok: true, checked: total, total, missingRanges: [] })
    expect(verified.head?.id).toBe(state.audit[0].id)

    // The oldest event, long out of the window, is still reachable and chains onward.
    const oldest = repo.query({}, null, 500)
    let cursor = oldest.nextCursor
    let last = oldest.events
    while (cursor !== null) {
      const page = repo.query({}, cursor, 500)
      last = page.events
      cursor = page.nextCursor
    }
    expect(last[last.length - 1].title).toBe('e0')
    second.close()
  })

  it('refuses in-place edits and deletions at the storage layer', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    await store.update((state) => void appendAudit(state, entry('one')))
    const db = store.database
    expect(() => db.exec("UPDATE audit SET json = '{}'")).toThrow(/append-only/)
    expect(() => db.exec('DELETE FROM audit')).toThrow(/append-only/)
    store.close()
  })

  it('ignores an in-memory edit of an already stored event', async () => {
    const file = await tempDb()
    const store = new SqliteTowerStore(file, seed)
    await store.load()
    await store.update((state) => void appendAudit(state, entry('one')))
    await store.update((state) => {
      state.audit[0].detail = 'rewritten'
    })
    store.close()
    const reopened = new SqliteTowerStore(file, seed)
    expect((await reopened.load()).audit[0].detail).toBe('detail of one')
    reopened.close()
  })

  it('verifies a slice against its predecessor anchor and reports tampering and gaps', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    await store.update((state) => {
      for (let i = 0; i < 6; i++) appendAudit(state, entry(`e${i}`))
    })
    const repo = new AuditRepository(store.database)
    const all = repo.query({}, null, 10).events // newest first
    expect(repo.verify({ fromSeq: all[3].seq, toSeq: all[1].seq })).toMatchObject({ ok: true, checked: 3 })

    // Simulate an administrator bypassing the triggers.
    const db = store.database
    db.exec('DROP TRIGGER audit_no_update; DROP TRIGGER audit_no_delete')
    db.prepare('UPDATE audit SET json = ? WHERE id = ?').run(
      JSON.stringify({ ...all[2], detail: 'tampered' }),
      all[2].id,
    )
    const tampered = repo.verify()
    expect(tampered.ok).toBe(false)
    expect(tampered.problems.join()).toContain(all[2].id)

    db.prepare('DELETE FROM audit WHERE id = ?').run(all[4].id)
    const gap = repo.verify()
    expect(gap.missingRanges).toEqual([{ fromSeq: all[4].seq, toSeq: all[4].seq }])
    store.close()
  })

  it('filters by actor, rule, time and text', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    await store.update((state) => {
      appendAudit(state, entry('deploy a', { actor: 'alice', ruleId: 'R1', bindingId: 'b1' }))
      appendAudit(state, entry('deny edit', { actor: 'bob', ruleId: 'PATH-DENIED', kind: 'deny' }))
      appendAudit(state, entry('100% done_', { actor: 'alice' }))
    })
    const repo = new AuditRepository(store.database)
    expect(repo.query({ actor: 'alice' }).events.map((e) => e.title)).toEqual(['100% done_', 'deploy a'])
    expect(repo.query({ ruleId: 'PATH-DENIED' }).total).toBe(1)
    expect(repo.query({ kind: 'deny' }).events[0].title).toBe('deny edit')
    expect(repo.query({ text: '100%' }).events).toHaveLength(1)
    expect(repo.query({ text: '%' }).events).toHaveLength(1)
    expect(repo.query({ from: '2999-01-01T00:00:00Z' }).events).toHaveLength(0)
    expect(repo.query({ bindingId: 'b1' }).events).toHaveLength(1)
    store.close()
  })

  it('records the identity fields of a version 2 event in its hash', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    await store.update((state) => {
      appendAudit(state, entry('review', { actorId: 'tok_1', actorRole: 'reviewer', reason: 'looks right' }))
    })
    const repo = new AuditRepository(store.database)
    expect(repo.verify().ok).toBe(true)
    store.database.exec('DROP TRIGGER audit_no_update')
    const stored = repo.query().events[0]
    store.database
      .prepare('UPDATE audit SET json = ? WHERE id = ?')
      .run(JSON.stringify({ ...stored, actorRole: 'admin' }), stored.id)
    expect(repo.verify().ok).toBe(false)
    store.close()
  })
})

describe('durable commit', () => {
  const runRow = (id: string) => ({ id, status: 'running' }) as unknown as Run

  it('rejects, restores memory and reports degraded storage when the write fails', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    store.database.exec(
      "CREATE TRIGGER fail_runs BEFORE INSERT ON runs BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    )
    await expect(
      store.commit((state) => {
        state.runs.unshift(runRow('r1'))
        appendAudit(state, entry('accepted'))
      }),
    ).rejects.toBeInstanceOf(StorageError)
    expect(store.get().runs).toEqual([])
    expect(store.get().audit).toEqual([])
    expect(store.auditTotal()).toBe(0)
    expect(store.health()).toMatchObject({ degraded: true })
    expect(store.health().lastError).toContain('disk full')

    store.database.exec('DROP TRIGGER fail_runs')
    await store.commit((state) => void state.runs.unshift(runRow('r1')))
    expect(store.health().degraded).toBe(false)
    expect(store.get().runs).toHaveLength(1)
    store.close()
  })

  it('passes a mutator error through unchanged and leaves state untouched', async () => {
    const store = new SqliteTowerStore(':memory:', seed)
    await store.load()
    await expect(
      store.commit((state) => {
        state.runs.unshift(runRow('r1'))
        throw new Error('Run not found.')
      }),
    ).rejects.toThrow('Run not found.')
    expect(store.get().runs).toEqual([])
    expect(store.health().degraded).toBe(false)
    store.close()
  })
})

describe('migrations', () => {
  it('upgrades an old database in place, keeping a backup and its data', async () => {
    const file = await tempDb()
    const { DatabaseSync } = await import('node:sqlite')
    const old = new DatabaseSync(file)
    old.exec(`CREATE TABLE audit (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, json TEXT NOT NULL);
      CREATE TABLE bindings (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, json TEXT NOT NULL);
      CREATE TABLE runs (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, json TEXT NOT NULL);
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES (1, 'baseline', 'x');
      INSERT INTO meta VALUES ('settings', '{"repositoryRoots":["/old"]}');`)
    old.prepare('INSERT INTO audit (id, json) VALUES (?, ?)').run(
      'evt_old',
      JSON.stringify({
        id: 'evt_old',
        at: '2025-01-01T00:00:00Z',
        kind: 'system',
        title: 'old',
        detail: '',
        actor: 'ann',
        bindingId: 'b',
        runId: 'r',
        ruleId: null,
        stage: null,
        policyVersion: null,
      }),
    )
    old.close()

    const store = new SqliteTowerStore(file, seed)
    expect(store.migration.applied).toEqual(
      MIGRATIONS.filter((migration) => migration.version > 1).map(
        (migration) => `${migration.version}:${migration.name}`,
      ),
    )
    expect(store.migration.backup && existsSync(store.migration.backup)).toBe(true)
    const state = await store.load()
    expect(state.settings.repositoryRoots).toEqual(['/old'])
    expect(new AuditRepository(store.database).count({ actor: 'ann', runId: 'r' })).toBe(1)
    store.close()

    const again = new SqliteTowerStore(file, seed)
    expect(again.migration.applied).toEqual([])
    again.close()
  })
})
