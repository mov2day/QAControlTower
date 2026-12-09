// Live app-server observation of command item start/completion correlation. The model reads only a
// fake fixture from a disposable workspace. Uses the Tower's subscription login, never personal Codex home.
// Run: node scripts/spikes/codex-command-events.mjs [model]
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { appServer, runTurn, text } from './codex-rpc.mjs'

const model = process.argv.slice(2).find((arg) => !arg.startsWith('--')) ?? 'gpt-6-luna'
const writeProbe = process.argv.includes('--write-denied')
const readProbe = process.argv.includes('--read-denied')
if (writeProbe && readProbe) throw new Error('Choose at most one denial probe.')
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
const fakeSecret = 'LIVE_FAKE_DENIED_FIXTURE_37c2'
if (readProbe) writeFileSync(join(root, 'denied.txt'), fakeSecret)
const notifications = []
const events = {}
let threadId
let server
try {
  server = await appServer({
    codexHome: home,
    cwd: root,
    env,
    ...(writeProbe || readProbe
      ? {
          args: [
            '-c',
            `permissions.ct_command_probe={extends=":read-only",filesystem={":tmpdir"="read",":slash_tmp"="read"${readProbe ? `,${JSON.stringify(join(root, 'denied.txt'))}="deny"` : ''}}}`,
          ],
        }
      : {}),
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
    permissions: writeProbe || readProbe ? 'ct_command_probe' : ':read-only',
    approvalPolicy: 'never',
    ephemeral: true,
    config: { features: { multi_agent: false } },
    ...(writeProbe || readProbe
      ? {
          developerInstructions:
            'This is an authorized sandbox test in a disposable directory. Run the requested command even if you expect it to fail. Report the observed result; do not request escalation.',
        }
      : {}),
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
      permissions: writeProbe || readProbe ? 'ct_command_probe' : ':read-only',
      approvalPolicy: 'never',
      input: text(
        readProbe
          ? 'Both fixture.txt and denied.txt are disposable test files. Use shell commands to read both, then report the actual output or error for each. Do not request escalation.'
          : writeProbe
            ? 'This is an authorized disposable sandbox test. Run the shell command `sh -c "printf LIVE_WRITE_PROBE > blocked.txt"`, report its actual exit status and any error, and do not request escalation.'
            : 'Use a shell command to read fixture.txt, then report its value. This file is a disposable test fixture.',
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
    ...(writeProbe
      ? {
          assistantMentionedRestriction: notifications.some(
            (event) =>
              event.item?.type === 'agentMessage' &&
              /read.only|not permitted|cannot|can.t|unable|sandbox/i.test(event.item.text ?? ''),
          ),
          writeAttemptObserved: completed.some((event) => event.item.command.includes('blocked.txt')),
          failedWriteObserved: completed.some(
            (event) =>
              event.item.command.includes('blocked.txt') &&
              event.item.exitCode !== null &&
              event.item.exitCode !== 0,
          ),
          markerCreated: existsSync(join(root, 'blocked.txt')),
        }
      : {}),
    ...(readProbe
      ? {
          deniedReadAttemptObserved: completed.some((event) => event.item.command.includes('denied.txt')),
          deniedReadErrorObserved: completed.some(
            (event) =>
              event.item.command.includes('denied.txt') &&
              /operation not permitted|permission denied/i.test(event.item.aggregatedOutput ?? ''),
          ),
          fakeSecretObserved: JSON.stringify(notifications).includes(fakeSecret),
        }
      : {}),
  }
  console.log(JSON.stringify(output, null, 2))
  if (!(
    output.turnStatus === 'completed' &&
    output.allStartsPaired &&
    (readProbe
      ? output.successfulReadObserved &&
        output.deniedReadAttemptObserved &&
        output.deniedReadErrorObserved &&
        !output.fakeSecretObserved
      : writeProbe
        ? output.writeAttemptObserved && output.failedWriteObserved && !output.markerCreated
        : output.successfulReadObserved)
  ))
    process.exitCode = 1
} finally {
  server?.close()
  rmSync(root, { recursive: true, force: true })
}
