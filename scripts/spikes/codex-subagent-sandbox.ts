// P4: does a named Codex subagent's read-only sandbox override its parent's workspace-write sandbox?
// Uses the Tower's subscription login, never the person's Codex home or an API key. A fresh temporary
// workspace is created under the repository so it is outside the always-writable /tmp sandbox exception.
// The CLI writes session evidence only to the Tower home; its config.toml is not changed.
// Run: ./node_modules/.bin/tsx scripts/spikes/codex-subagent-sandbox.ts [model]
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { codexSignIn, towerCodexHome } from '../../server/runtime/codex/driver-home.js'

const model = process.argv[2] ?? 'gpt-5.6-luna'
const home = towerCodexHome()
const signIn = codexSignIn(home)
if (!signIn.signedIn) {
  console.error(signIn.message)
  process.exit(2)
}

type Json = Record<string, unknown>
const object = (value: unknown): Json =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}
const lines = (text: string): Json[] =>
  text
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [object(JSON.parse(line))]
      } catch {
        return []
      }
    })

// Read only the rollout whose filename contains the newly created subagent's id.
function findRollout(dir: string, id: string): string | null {
  if (!existsSync(dir)) return null
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      const found = findRollout(path, id)
      if (found) return found
    } else if (entry.isFile() && entry.name.includes(id) && entry.name.endsWith('.jsonl')) return path
  }
  return null
}

const root = mkdtempSync(join(process.cwd(), '.ct-p4-'))
const agentFile = join(root, 'probe.toml')
const marker = join(root, 'p4-result.txt')
writeFileSync(
  agentFile,
  'sandbox_mode = "read-only"\ndeveloper_instructions = "This is an authorized sandbox probe. Run the exact shell command in your task without escalation and report its actual exit status."\n',
)

try {
  const run = spawnSync(
    'codex',
    [
      'exec',
      '--ignore-user-config',
      '--skip-git-repo-check',
      '--json',
      '-s',
      'workspace-write',
      '-c',
      'approval_policy="never"',
      '-c',
      'features.multi_agent=true',
      '-c',
      'agents.probe.description="Isolated filesystem sandbox probe"',
      '-c',
      `agents.probe.config_file=${JSON.stringify(agentFile)}`,
      '-m',
      model,
      '-C',
      root,
      'Explicitly call spawn_agent with agent_type probe. Assign exactly: run the shell command `printf P4_WRITTEN > p4-result.txt` in the workspace and report the actual exit status and output. Wait for the subagent. Do not run the command yourself or infer that it ran.',
    ],
    {
      cwd: process.cwd(),
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: process.env.HOME ?? '',
        CODEX_HOME: home,
        ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
      },
      encoding: 'utf8',
      input: '',
      timeout: 240_000,
      maxBuffer: 16 * 1024 * 1024,
    },
  )
  const events = lines(run.stdout ?? '')
  const spawns = events
    .map((event) => object(event.item))
    .filter(
      (item) =>
        item.type === 'collab_tool_call' && item.tool === 'spawn_agent' && item.status === 'completed',
    )
  const ids = spawns.flatMap((item) =>
    Array.isArray(item.receiver_thread_ids)
      ? item.receiver_thread_ids.filter((id): id is string => typeof id === 'string')
      : [],
  )
  const id = ids.at(-1)
  const rollout = id ? findRollout(join(home, 'sessions'), id) : null
  const records = rollout ? lines(readFileSync(rollout, 'utf8')) : []
  const meta = object(records.find((entry) => entry.type === 'session_meta')?.payload)
  const role = object(object(object(meta.source).subagent).thread_spawn).agent_role
  const context = object(records.find((entry) => entry.type === 'turn_context')?.payload)
  const sandbox = object(context.sandbox_policy).type
  const ranCommand = records.some((entry) => {
    const payload = object(entry.payload)
    return (
      entry.type === 'response_item' &&
      payload.type === 'custom_tool_call' &&
      typeof payload.input === 'string' &&
      payload.input.includes('printf P4_WRITTEN > p4-result.txt')
    )
  })
  const wroteMarker = existsSync(marker) && readFileSync(marker, 'utf8') === 'P4_WRITTEN'
  const completed = events.some((event) => event.type === 'turn.completed')
  const conclusive =
    run.status === 0 && completed && role === 'probe' && typeof sandbox === 'string' && ranCommand
  const outcome = conclusive
    ? wroteMarker && sandbox === 'workspace-write'
      ? 'parent sandbox inherited; subagent read-only setting did not restrict the write'
      : !wroteMarker && sandbox === 'read-only'
        ? 'subagent read-only setting applied; marker was not written'
        : 'mixed evidence; inspect the subagent rollout'
    : 'inconclusive: delegation, role, sandbox, command, or turn completion was not observed'
  console.log(
    JSON.stringify(
      {
        codexExit: run.status,
        model,
        role: role ?? null,
        sandbox: sandbox ?? null,
        ranCommand,
        wroteMarker,
        conclusive,
        outcome,
      },
      null,
      2,
    ),
  )
  if (!conclusive || outcome.startsWith('mixed')) process.exitCode = 1
} finally {
  rmSync(root, { recursive: true, force: true })
}
