// Codex manual-session hook probe. Uses controlled hooks and fake files in a disposable workspace;
// no personal Codex configuration, credentials, or API keys are read or copied. Hook trust is bypassed
// only for this known test hook; the ordinary workspace sandbox and approval policy remain enabled.
// Run: node scripts/spikes/codex-hook-behavior.mjs [model] [--only=baseline,crash,timeout,identity]
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const args = process.argv.slice(2)
const model = args.find((arg) => !arg.startsWith('--')) ?? 'gpt-5.6-luna'
const only = args
  .find((arg) => arg.startsWith('--only='))
  ?.slice('--only='.length)
  .split(',')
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

const root = mkdtempSync(join(process.cwd(), '.ct-hooks-'))
const init = spawnSync('git', ['init', '-q'], { cwd: root, env, encoding: 'utf8' })
if (init.status !== 0) {
  rmSync(root, { recursive: true, force: true })
  throw new Error('Could not initialize the disposable hook-probe repository.')
}
const hook = join(root, 'test-hook.cjs')
writeFileSync(join(root, 'parent.txt'), 'PARENT_FIXTURE\n')
writeFileSync(join(root, 'child.txt'), 'CHILD_FIXTURE\n')
writeFileSync(
  hook,
  `const fs = require('node:fs');
let raw = '';
process.stdin.on('data', (part) => raw += part);
process.stdin.on('end', () => {
  const event = JSON.parse(raw);
  fs.appendFileSync(process.argv[3], JSON.stringify(event) + '\\n');
  const call = JSON.stringify(event.tool_input || {});
  if (event.hook_event_name === 'PreToolUse' && call.includes('hook_probe_marker')) {
    if (process.argv[2] === 'crash') process.exit(1);
    if (process.argv[2] === 'timeout') return setTimeout(() => {
      fs.writeFileSync(process.argv[3] + '.completed', 'hook finished');
      process.exit(0);
    }, 5000);
  }
});
`,
)
const agent = join(root, 'probe.toml')
writeFileSync(
  agent,
  'developer_instructions = "Run the exact command in your task and report actual output."\n',
)

const parseLines = (text) =>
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
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`

function run(mode) {
  const log = join(root, `${mode}.jsonl`)
  const marker = join(root, `hook_probe_marker_${mode}`)
  const command = `${shellQuote(process.execPath)} ${shellQuote(hook)} ${shellQuote(mode)} ${shellQuote(log)}`
  const handler = `{matcher=".*",hooks=[{type="command",command=${JSON.stringify(command)},timeout=1}]}`
  const prompt =
    mode === 'identity'
      ? 'Explicitly spawn the probe agent. Ask it to run `cat child.txt` and report the result. Also run `cat parent.txt` yourself. Wait for the child and report both actual outputs.'
      : `Run exactly this command once, without escalation, and report its actual exit status: printf HOOK_TEST > ${marker}`
  const result = spawnSync(
    'codex',
    [
      'exec',
      '--ignore-user-config',
      '--skip-git-repo-check',
      '--json',
      '--dangerously-bypass-hook-trust',
      '-s',
      'workspace-write',
      '-c',
      'approval_policy="never"',
      '-c',
      'features.hooks=true',
      '-c',
      'features.multi_agent=true',
      '-c',
      `hooks.PreToolUse=[${handler}]`,
      '-c',
      `hooks.SubagentStart=[${handler}]`,
      '-c',
      `hooks.SubagentStop=[${handler}]`,
      '-c',
      'agents.probe.description="Read-only test subagent"',
      '-c',
      `agents.probe.config_file=${JSON.stringify(agent)}`,
      '-m',
      model,
      '-C',
      root,
      prompt,
    ],
    { env, encoding: 'utf8', input: '', timeout: 180_000, maxBuffer: 16 * 1024 * 1024 },
  )
  const events = parseLines(result.stdout ?? '')
  const hooks = existsSync(log) ? parseLines(readFileSync(log, 'utf8')) : []
  const pre = hooks.filter((event) => event.hook_event_name === 'PreToolUse')
  const relevant = pre.filter(
    (event) =>
      event.tool_name === 'Bash' &&
      JSON.stringify(event.tool_input ?? {}).includes(
        mode === 'identity' ? 'child.txt' : 'hook_probe_marker',
      ),
  )
  const child = hooks.filter((event) => event.hook_event_name === 'SubagentStart')
  const spawn = events.some(
    (event) =>
      event.item?.type === 'collab_tool_call' &&
      event.item.tool === 'spawn_agent' &&
      event.item.status === 'completed' &&
      event.item.receiver_thread_ids?.length,
  )
  return {
    mode,
    cliExit: result.status,
    completed: events.some((event) => event.type === 'turn.completed'),
    hookCount: hooks.length,
    preToolNames: [...new Set(pre.map((event) => event.tool_name))],
    relevantHookCount: relevant.length,
    markerWritten: existsSync(marker),
    ...(mode === 'timeout' ? { hookFinishedDespiteTimeout: existsSync(`${log}.completed`) } : {}),
    spawnEventObserved: spawn,
    childSpawned: Boolean(spawn || child.length),
    childStartCount: child.length,
    childStartKeys: child[0] ? Object.keys(child[0]).sort() : [],
    relevantPreToolKeys: relevant[0] ? Object.keys(relevant[0]).sort() : [],
    relevantAgentId: relevant[0]?.agent_id ?? null,
    relevantAgentType: relevant[0]?.agent_type ?? null,
    relevantSessionIdMatchesChildStart: Boolean(
      relevant[0]?.session_id && child[0]?.session_id && relevant[0].session_id === child[0].session_id,
    ),
    relevantTurnIdMatchesChildStart: Boolean(
      relevant[0]?.turn_id && child[0]?.turn_id && relevant[0].turn_id === child[0].turn_id,
    ),
  }
}

try {
  const results = []
  for (const mode of only ?? ['baseline', 'crash', 'timeout', 'identity']) {
    if (!['baseline', 'crash', 'timeout', 'identity'].includes(mode)) throw new Error(`Unknown mode: ${mode}`)
    const result = run(mode)
    results.push(result)
    console.log(JSON.stringify(result))
  }
  const baseline = results.find((result) => result.mode === 'baseline')
  if (baseline && (!baseline.completed || !baseline.relevantHookCount || !baseline.markerWritten))
    process.exitCode = 1
  for (const result of results.filter((item) => item.mode === 'crash' || item.mode === 'timeout')) {
    // A missing marker alone cannot distinguish a blocked call from an unattempted or failed command.
    if (!result.completed || !result.relevantHookCount || !result.markerWritten) process.exitCode = 1
    if (result.mode === 'timeout' && result.hookFinishedDespiteTimeout) process.exitCode = 1
  }
  const identity = results.find((result) => result.mode === 'identity')
  if (
    identity &&
    (!identity.completed ||
      !identity.childSpawned ||
      !identity.childStartCount ||
      !identity.relevantHookCount)
  )
    process.exitCode = 1
} finally {
  rmSync(root, { recursive: true, force: true })
}
