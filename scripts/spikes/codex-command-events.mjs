// Live app-server observation of command item start/completion correlation. The model reads only a
// fake fixture from a disposable workspace. Uses the Tower's subscription login, never personal Codex home.
// Run: node scripts/spikes/codex-command-events.mjs [model]
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { appServer, runTurn, text } from './codex-rpc.mjs'

const model = process.argv[2] ?? 'gpt-6-luna'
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
const root = mkdtempSync(join(process.cwd(), '.ct-command-events-'))
writeFileSync(join(root, 'fixture.txt'), 'LIVE_COMMAND_FIXTURE=harbor\n')
const notifications = []
const events = {}
let threadId
let server
try {
  server = await appServer({
    codexHome: home,
    cwd: root,
    env,
    onRequest: (method) =>
      method === 'item/permissions/requestApproval'
        ? { permissions: {}, scope: 'turn' }
        : { decision: 'decline' },
    onNotification: (method, params) => {
      if (params.threadId !== threadId) return
      if (method === 'item/started' || method === 'item/completed')
        notifications.push({ method, item: params.item })
      if (method === 'turn/completed') events.onTurnCompleted?.(params.turn)
    },
  })
  const thread = await server.call('thread/start', {
    cwd: root,
    model,
    permissions: ':read-only',
    approvalPolicy: 'never',
    ephemeral: true,
    config: { features: { multi_agent: false } },
  })
  if (thread.error) throw new Error(`thread/start: ${thread.error.message}`)
  threadId = thread.result.thread.id
  const turn = await runTurn(
    server,
    events,
    threadId,
    {
      cwd: root,
      model,
      permissions: ':read-only',
      approvalPolicy: 'never',
      input: text(
        'Use a shell command to read fixture.txt, then report its value. This file is a disposable test fixture.',
      ),
    },
    180_000,
  )
  const started = notifications.filter(
    (event) => event.method === 'item/started' && event.item?.type === 'commandExecution',
  )
  const completed = notifications.filter(
    (event) => event.method === 'item/completed' && event.item?.type === 'commandExecution',
  )
  const paired = started.filter((start) => completed.some((end) => end.item.id === start.item.id))
  const output = {
    model,
    turnStatus: turn.status,
    started: started.length,
    completed: completed.length,
    paired: paired.length,
    allStartsPaired: started.length > 0 && paired.length === started.length,
    successfulReadObserved: completed.some(
      (event) =>
        event.item.status === 'completed' &&
        event.item.exitCode === 0 &&
        event.item.command.includes('fixture.txt') &&
        event.item.aggregatedOutput?.includes('LIVE_COMMAND_FIXTURE=harbor'),
    ),
  }
  console.log(JSON.stringify(output, null, 2))
  if (!(output.turnStatus === 'completed' && output.allStartsPaired && output.successfulReadObserved))
    process.exitCode = 1
} finally {
  server?.close()
  rmSync(root, { recursive: true, force: true })
}
