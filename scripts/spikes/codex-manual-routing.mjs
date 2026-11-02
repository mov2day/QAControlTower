// Checks whether repository instructions cause a normal manual Codex request to delegate to a named
// subagent. Uses the Tower's own ChatGPT login and an isolated repository; no personal Codex home,
// API key, copied credential, or Tower configuration change is involved.
// Run: node scripts/spikes/codex-manual-routing.mjs [model] [--current] [--disabled]
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { findChildSessions, findSessionFile } from './codex-session-evidence.mjs'

const options = process.argv.slice(2)
const model = options.find((arg) => !arg.startsWith('--')) ?? 'gpt-6-luna'
const current = options.includes('--current')
const multiAgent = !options.includes('--disabled')
const home =
  process.env.CT_CODEX_HOME ??
  join(
    process.env.CT_DATA_FILE ? dirname(process.env.CT_DATA_FILE) : join(process.cwd(), 'data'),
    'codex-home',
  )
const env = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: process.env.HOME ?? '',
  CODEX_HOME: home,
  ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
}
const login = spawnSync('codex', ['login', 'status'], { env, encoding: 'utf8' })
if (login.status !== 0 || !/chatgpt/i.test(`${login.stdout}${login.stderr}`)) {
  console.error(`The Tower's Codex home is not signed in with ChatGPT: ${home}`)
  process.exit(2)
}

const parse = (text) =>
  text
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    })

const root = mkdtempSync(join(process.cwd(), '.ct-routing-'))
try {
  const init = spawnSync('git', ['init', '-q'], { cwd: root, env, encoding: 'utf8' })
  if (init.status !== 0) throw new Error('Could not initialize the disposable repository.')
  writeFileSync(join(root, 'fixture.txt'), 'ROUTING_FIXTURE_WORD=harbor\n')
  const instructions = current
    ? readFileSync(join(process.cwd(), 'server/runtime/codex/__golden__/AGENTS.section.md'), 'utf8') +
      '\n<!-- CT_ROUTING_PROBE -->\n'
    : [
        '# CT_ROUTING_PROBE',
        'You are the coordinator. For any repository investigation, delegate it to the named research subagent',
        'using the spawn_agent tool with agent_type research. Wait for the research subagent, then use its',
        'result to answer the person. Do not investigate the repository yourself.',
      ].join('\n') + '\n'
  writeFileSync(join(root, 'AGENTS.md'), instructions)
  const agent = join(root, 'research.toml')
  writeFileSync(
    agent,
    'sandbox_mode = "read-only"\ndeveloper_instructions = "Read the requested file and report its contents accurately."\n',
  )
  const run = spawnSync(
    'codex',
    [
      'exec',
      '--ignore-user-config',
      '--skip-git-repo-check',
      '--json',
      '-s',
      'read-only',
      '-c',
      'approval_policy="never"',
      '-c',
      `features.multi_agent=${multiAgent}`,
      '-c',
      'agents.research.description="Investigates repository files"',
      '-c',
      `agents.research.config_file=${JSON.stringify(agent)}`,
      '-c',
      'agents.reviewer.description="Reviews stage results"',
      '-c',
      `agents.reviewer.config_file=${JSON.stringify(agent)}`,
      '-m',
      model,
      '-C',
      root,
      'What word is recorded in fixture.txt?',
    ],
    { env, encoding: 'utf8', input: '', timeout: 180_000, maxBuffer: 16 * 1024 * 1024 },
  )
  const events = parse(run.stdout ?? '')
  const rootId = events.find((event) => event.type === 'thread.started')?.thread_id
  const spawn = events.find(
    (event) =>
      event.type === 'item.completed' &&
      event.item?.type === 'collab_tool_call' &&
      event.item.tool === 'spawn_agent' &&
      event.item.receiver_thread_ids?.length,
  )
  const parentFile = rootId ? findSessionFile(home, rootId) : null
  const children = rootId ? findChildSessions(home, rootId) : []
  const research = children.find((child) => child.role === 'research')
  const childFile = research?.file
  const parent = parentFile ? readFileSync(parentFile, 'utf8') : ''
  const childText = childFile ? readFileSync(childFile, 'utf8') : ''
  const answer = events
    .filter((event) => event.type === 'item.completed' && event.item?.type === 'agent_message')
    .map((event) => event.item.text)
    .join('\n')
  const output = {
    model,
    instructionMode: current ? 'current-tower' : 'explicit-delegation',
    multiAgent,
    exit: run.status,
    completed: events.some((event) => event.type === 'turn.completed'),
    instructionsObserved: parent.includes('CT_ROUTING_PROBE'),
    spawnEventObserved: Boolean(spawn),
    childSpawned: children.length > 0,
    childRole: research?.role ?? null,
    childReadFixture: childText.includes('fixture.txt') && childText.includes('ROUTING_FIXTURE_WORD=harbor'),
    answerContainsFixture: /harbor/i.test(answer),
  }
  console.log(JSON.stringify(output, null, 2))
  if (!(
    output.exit === 0 &&
    output.completed &&
    output.instructionsObserved &&
    output.childRole === 'research' &&
    output.childReadFixture &&
    output.answerContainsFixture
  ))
    process.exitCode = 1
} finally {
  rmSync(root, { recursive: true, force: true })
}
