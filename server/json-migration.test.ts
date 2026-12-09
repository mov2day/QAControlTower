// @vitest-environment node
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { TowerState } from '../src/types.js'
import { appendAudit } from './audit.js'
import { migrateJsonToSqlite } from './json-migration.js'

describe('JSON to SQLite migration', () => {
  it('backs up the JSON file, imports everything and verifies the audit chain', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ct-mig-'))
    const json = join(dir, 'tower.json')
    const state: TowerState = { bindings: [], runs: [], audit: [], settings: { repositoryRoots: ['/x'] } }
    for (let i = 0; i < 3; i++)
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
    await writeFile(json, JSON.stringify(state))

    const result = await migrateJsonToSqlite(json, join(dir, 'tower.db'))
    expect(result).toMatchObject({ auditEvents: 3, auditChainOk: true })
    expect(existsSync(result.backup)).toBe(true)
    expect(await readFile(result.backup, 'utf8')).toBe(JSON.stringify(state))
    await expect(migrateJsonToSqlite(json, join(dir, 'tower.db'))).rejects.toThrow(/already exists/)
    await expect(migrateJsonToSqlite(join(dir, 'missing.json'), join(dir, 'other.db'))).rejects.toThrow(
      /No JSON/,
    )
  })
})
