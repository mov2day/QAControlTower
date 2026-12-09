// @vitest-environment node
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { TowerState } from '../src/types.js'
import { RepoMemory } from './repo-memory.js'
import { SqliteTowerStore } from './sqlite-store.js'

const ADMIN = 'ct_memory_admin'
let child: ChildProcess
let base = ''
let ids: string[] = []
let repoDir = ''

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => resolve(port))
    })
  })
const api = (path: string, init: RequestInit = {}) =>
  fetch(`${base}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN}` },
  })

beforeAll(async () => {
  const port = await freePort()
  base = `http://127.0.0.1:${port}`
  const dir = await mkdtemp(join(tmpdir(), 'ct-memory-'))
  const file = join(dir, 'tower.db')
  repoDir = join(dir, 'repo')
  await mkdir(repoDir)
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }))
  const binding = {
    id: 'b1',
    repositoryName: 'repo',
    repositoryPath: repoDir,
    runtime: 'claude-code',
    status: 'published',
    policyVersion: 1,
    agents: [],
    pipeline: [],
    budgets: { maxRunMinutes: 5, maxRepairAttempts: 1 },
    revokedSkills: [],
    createdAt: '',
    updatedAt: '',
    publishedAt: null,
    revocation: null,
    lastDeployment: null,
  }
  const store = new SqliteTowerStore(file, (): TowerState => ({
    bindings: [binding as never],
    runs: [],
    audit: [],
    settings: { repositoryRoots: [dir] },
  }))
  await store.load()
  const memory = new RepoMemory(store.database)
  ids = memory
    .propose('b1', [
      { kind: 'command', content: '`pnpm test` ran successfully (exit 0).' },
      { kind: 'flaky_test', content: 'login is flaky' },
    ])
    .map((entry) => entry.id)
  store.database
    .prepare('INSERT INTO runs (id, json) VALUES (?, ?)')
    .run(
      'run_m',
      JSON.stringify({
        id: 'run_m',
        bindingId: 'b1',
        snapshot: { hash: 'h' },
        memory: { ids: [ids[0]], hash: 'abc123abc123abc' },
      }),
    )
  child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    env: {
      ...process.env,
      PORT: String(port),
      CT_DATA_FILE: file,
      CT_API_TOKEN: ADMIN,
      CT_REPOSITORY_ROOTS: dir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Tower did not start')), 20_000)
    child.stdout!.on('data', (chunk: Buffer) => {
      if (String(chunk).includes('listening')) {
        clearTimeout(timer)
        resolve()
      }
    })
    child.on('exit', () => reject(new Error('Tower exited early')))
  })
}, 30_000)

afterAll(() => {
  child?.kill()
})

describe('repo memory API', () => {
  it('lists, summarises, approves, rejects and deletes, scoped to the binding', async () => {
    const list = (await (await api('/api/bindings/b1/memory')).json()) as {
      entries: { id: string; status: string }[]
      counts: Record<string, number>
    }
    expect(list.entries).toHaveLength(2)
    expect(list.counts.proposed).toBe(2)

    const approved = await api(`/api/bindings/b1/memory/${ids[0]}/approve`, { method: 'POST', body: '{}' })
    expect(approved.status).toBe(200)
    expect(((await approved.json()) as { status: string }).status).toBe('approved')
    expect(
      (await api(`/api/bindings/b2/memory/${ids[1]}/approve`, { method: 'POST', body: '{}' })).status,
    ).toBe(404)
    expect(
      (await api(`/api/bindings/b1/memory/${ids[1]}/reject`, { method: 'POST', body: '{}' })).status,
    ).toBe(200)

    const summary = (await (await api('/api/memory/summary')).json()) as Record<
      string,
      Record<string, number>
    >
    expect(summary.b1).toMatchObject({ approved: 1, rejected: 1, proposed: 0 })

    expect((await api(`/api/bindings/b1/memory/${ids[1]}`, { method: 'DELETE' })).status).toBe(200)
    expect((await api(`/api/bindings/b1/memory/${ids[1]}`, { method: 'DELETE' })).status).toBe(404)
  })

  it('seeds from the repository and writes approved entries to the runtime file', async () => {
    const seeded = (await (
      await api('/api/bindings/b1/memory/seed', { method: 'POST', body: '{}' })
    ).json()) as { found: number; proposed: number }
    expect(seeded).toEqual({ found: 1, proposed: 1 })
    expect(
      (
        (await (await api('/api/bindings/b1/memory/seed', { method: 'POST', body: '{}' })).json()) as {
          proposed: number
        }
      ).proposed,
    ).toBe(0)
    const written = (await (
      await api('/api/bindings/b1/memory/sync', { method: 'POST', body: '{}' })
    ).json()) as { file: string; entries: number; changed: boolean }
    expect(written).toMatchObject({ file: 'CLAUDE.md', entries: 1, changed: true })
    expect(await readFile(join(repoDir, 'CLAUDE.md'), 'utf8')).toContain('pnpm test')
    expect((await api('/api/bindings/nope/memory/sync', { method: 'POST', body: '{}' })).status).toBe(404)
  })

  it('shows the entries a run was shown on its snapshot', async () => {
    const body = (await (await api('/api/runs/run_m/snapshot')).json()) as {
      memory: { total: number; entries: { id: string }[] }
    }
    expect(body.memory.total).toBe(1)
    expect(body.memory.entries.map((entry) => entry.id)).toEqual([ids[0]])
  })

  it('refuses without credentials', async () => {
    expect((await fetch(`${base}/api/bindings/b1/memory`)).status).toBe(401)
  })
})
