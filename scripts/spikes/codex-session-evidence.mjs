// Probe support: inspect only session metadata in the Tower's Codex home to find direct children.
// Some GPT-6 collaboration calls are absent from the CLI/app-server item stream even when a child
// was created, so an event stream alone cannot prove that no delegation happened.
import { closeSync, existsSync, openSync, readSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function findSessionFile(home, id) {
  function find(dir) {
    if (!existsSync(dir)) return null
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        const child = find(path)
        if (child) return child
      } else if (entry.isFile() && entry.name.includes(id) && entry.name.endsWith('.jsonl')) return path
    }
    return null
  }
  return find(join(home, 'sessions'))
}

function metadata(file) {
  let descriptor
  try {
    descriptor = openSync(file, 'r')
    const buffer = Buffer.alloc(128 * 1024)
    const count = readSync(descriptor, buffer, 0, buffer.length, 0)
    const text = buffer.subarray(0, count).toString('utf8')
    const end = text.indexOf('\n')
    if (end < 0) return null
    const first = JSON.parse(text.slice(0, end))
    return first.type === 'session_meta' ? first.payload : null
  } catch {
    return null
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

/** Direct children created on the parent session's date or the next date, including after midnight. */
export function findChildSessions(home, parentId) {
  const parent = findSessionFile(home, parentId)
  if (!parent) return []
  const dayDir = dirname(parent)
  const dateParts = dayDir.slice(join(home, 'sessions').length + 1).split('/')
  const day = new Date(Date.UTC(Number(dateParts[0]), Number(dateParts[1]) - 1, Number(dateParts[2]) + 1))
  const nextDay = Number.isNaN(day.valueOf())
    ? null
    : join(
        home,
        'sessions',
        String(day.getUTCFullYear()),
        String(day.getUTCMonth() + 1).padStart(2, '0'),
        String(day.getUTCDate()).padStart(2, '0'),
      )
  const children = []
  for (const dir of [dayDir, nextDay].filter(Boolean)) {
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const file = join(dir, entry.name)
      const data = metadata(file)
      const spawn = data?.source?.subagent?.thread_spawn
      if (spawn?.parent_thread_id === parentId && typeof data?.id === 'string') {
        children.push({ id: data.id, role: spawn.agent_role ?? null, file })
      }
    }
  }
  return children
}
