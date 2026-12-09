// @vitest-environment node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findChildSessions, findSessionFile } from './codex-session-evidence.mjs'

const roots = []
function setup() {
  const home = mkdtempSync(join(tmpdir(), 'ct-probe-session-test-'))
  roots.push(home)
  const write = (date, id, source) => {
    const dir = join(home, 'sessions', ...date.split('-'))
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `rollout-${id}.jsonl`)
    writeFileSync(file, `${JSON.stringify({ type: 'session_meta', payload: { id, source } })}\n`)
    return file
  }
  return { home, write }
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('Codex probe session evidence', () => {
  it('finds an actual child by parent metadata even when no spawn event was emitted', () => {
    const { home, write } = setup()
    const parent = write('2026-11-02', 'parent', 'exec')
    const child = write('2026-11-02', 'child', {
      subagent: { thread_spawn: { parent_thread_id: 'parent', agent_role: 'research' } },
    })
    write('2026-11-02', 'unrelated', {
      subagent: { thread_spawn: { parent_thread_id: 'elsewhere', agent_role: 'research' } },
    })
    expect(findSessionFile(home, 'parent')).toBe(parent)
    expect(findChildSessions(home, 'parent')).toEqual([{ id: 'child', role: 'research', file: child }])
  })

  it('handles a child created after midnight and ignores invalid session files', () => {
    const { home, write } = setup()
    write('2026-10-31', 'parent', 'exec')
    const child = write('2026-11-01', 'child', {
      subagent: { thread_spawn: { parent_thread_id: 'parent', agent_role: 'probe' } },
    })
    writeFileSync(join(home, 'sessions', '2026', '10', '31', 'broken.jsonl'), 'not json\n')
    expect(findChildSessions(home, 'parent')).toEqual([{ id: 'child', role: 'probe', file: child }])
    expect(findChildSessions(home, 'missing')).toEqual([])
  })
})
