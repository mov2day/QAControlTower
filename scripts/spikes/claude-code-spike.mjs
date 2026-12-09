// THROWAWAY spike, not product code. Answers the open questions in docs/adapters-scoping.md section 7
// against a real Claude Code install. Uses the logged-in `claude` on PATH with the haiku model; a run is a
// handful of short sessions. Everything happens in a temporary directory.
//
//   node scripts/spikes/claude-code-spike.mjs [outputFile]
//
// It prints one line per question (CONFIRMED / DIFFERS / NOT OBSERVED) and writes the raw evidence as JSON.
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'ct-claude-spike-'))
const proj = join(root, 'proj')
mkdirSync(proj)
const sh = (cmd, args, cwd = proj) => spawnSync(cmd, args, { cwd, encoding: 'utf8' })
sh('git', ['init', '-q'])
writeFileSync(join(proj, 'a.txt'), 'hello from a.txt\n')
sh('git', ['add', '-A'])
sh('git', ['-c', 'user.email=a@b', '-c', 'user.name=x', 'commit', '-qm', 'init'])

const hookFile = join(root, 'hook.mjs')
writeFileSync(
  hookFile,
  `import { appendFileSync, readFileSync } from 'node:fs'
const raw = readFileSync(0, 'utf8')
let input = {}
try { input = JSON.parse(raw) } catch {}
appendFileSync(process.env.SPIKE_LOG, JSON.stringify({ at: Date.now(), input }) + '\\n')
const mode = process.env.SPIKE_MODE || 'ok'
const forbidden = input.hook_event_name === 'PreToolUse' && input.tool_name === 'Bash' && /forbidden/.test(JSON.stringify(input.tool_input))
if (mode === 'deny' && forbidden) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'spike: forbidden command' } }))
}
if (mode === 'exit2' && forbidden) { process.stderr.write('spike: blocked by exit 2'); process.exit(2) }
if (mode === 'crash' && input.hook_event_name === 'PreToolUse' && input.tool_name === 'Bash') { process.stderr.write('spike: hook crashed'); process.exit(1) }
`,
)

const hookEntry = (extra = {}) => ({ type: 'command', command: `node ${hookFile}`, ...extra })
const settingsFor = (name, extra = {}) => {
  const file = join(root, `settings-${name}.json`)
  writeFileSync(
    file,
    JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: '*', hooks: [hookEntry(extra)] }],
        PostToolUse: [{ matcher: '*', hooks: [hookEntry()] }],
        PostToolUseFailure: [{ matcher: '*', hooks: [hookEntry()] }],
        SubagentStart: [{ hooks: [hookEntry()] }],
        SubagentStop: [{ hooks: [hookEntry()] }],
        UserPromptSubmit: [{ hooks: [hookEntry()] }],
      },
    }),
  )
  return file
}

const evidence = { claudeVersion: sh('claude', ['--version']).stdout.trim(), scenarios: {} }

// Refuse to report anything if a session cannot authenticate: an errored session proves nothing, and
// "the command did not run" would otherwise look like "the hook blocked it".
{
  const probe = spawnSync(
    'claude',
    [
      '-p',
      'Reply with ok.',
      '--model',
      'haiku',
      '--output-format',
      'json',
      '--setting-sources',
      '',
      '--max-turns',
      '1',
    ],
    {
      cwd: proj,
      encoding: 'utf8',
      input: '',
      timeout: 120_000,
    },
  )
  let parsed = null
  try {
    parsed = JSON.parse(probe.stdout)
  } catch {
    /* not json */
  }
  if (!parsed || parsed.is_error) {
    console.error(
      `\nClaude Code could not run a session, so nothing below would be evidence:\n  ${String(parsed?.result ?? probe.stderr ?? probe.stdout).slice(0, 300)}\n\nLog in first (run \`claude\`, then /login) or set ANTHROPIC_API_KEY, and run this again.\n`,
    )
    rmSync(root, { recursive: true, force: true })
    process.exit(2)
  }
}

const verdicts = []
const say = (status, question, detail) => verdicts.push({ status, question, detail })

/** Runs claude -p in the temp project, isolated from user and repository settings. */
function run(
  name,
  prompt,
  {
    mode = 'ok',
    agents,
    tools = 'Bash Read',
    output = 'stream-json',
    extraArgs = [],
    hookExtra,
    turns = 6,
  } = {},
) {
  const log = join(root, `hooks-${name}.jsonl`)
  writeFileSync(log, '')
  const args = [
    '-p',
    prompt,
    '--model',
    'haiku',
    '--output-format',
    output,
    ...(output === 'stream-json' ? ['--verbose', '--include-hook-events'] : []),
    '--setting-sources',
    '',
    '--settings',
    settingsFor(name, hookExtra),
    '--allowedTools',
    tools,
    '--permission-mode',
    'dontAsk',
    '--max-turns',
    String(turns),
    ...(agents ? ['--agents', JSON.stringify(agents)] : []),
    ...extraArgs,
  ]
  const started = Date.now()
  const result = spawnSync('claude', args, {
    cwd: proj,
    encoding: 'utf8',
    input: '',
    timeout: 180_000,
    env: { ...process.env, SPIKE_LOG: log, SPIKE_MODE: mode },
  })
  const events = []
  for (const line of (result.stdout || '').split('\n')) {
    if (!line.trim()) continue
    try {
      events.push(JSON.parse(line))
    } catch {
      /* not json */
    }
  }
  const hooks = existsSync(log)
    ? readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line).input)
    : []
  const out = {
    name,
    exit: result.status,
    ms: Date.now() - started,
    stderr: (result.stderr || '').slice(0, 400),
    events,
    hooks,
  }
  const errored =
    (events.find((e) => e.type === 'result') ?? (events.length === 1 ? events[0] : null))?.is_error === true
  if (errored)
    say(
      'WARNING',
      `scenario "${name}" errored, so its verdicts are not evidence`,
      String((events.find((e) => e.type === 'result') ?? events[0])?.result).slice(0, 200),
    )
  evidence.scenarios[name] = { ...out, events: events.length > 400 ? events.slice(0, 400) : events }
  return out
}

const blocks = (events, role, type) =>
  events
    .filter((e) => e.type === role)
    .flatMap((e) => (Array.isArray(e.message?.content) ? e.message.content : []))
    .filter((b) => b.type === type)
const resultOf = (events) => events.find((e) => e.type === 'result')
const keys = (value) => (value && typeof value === 'object' ? Object.keys(value).sort() : [])

// 1. Exit code of a shell command: does PostToolUse / the stream carry it?
{
  const r = run(
    'exit-code',
    "Use the Bash tool to run exactly this command and nothing else: bash -c 'echo out; exit 3'. Then reply with the single word done.",
  )
  // A non-zero exit is reported through PostToolUseFailure, not PostToolUse (first live run, 2.1.310).
  const failure = r.hooks.find((h) => h.hook_event_name === 'PostToolUseFailure' && h.tool_name === 'Bash')
  const toolResults = blocks(r.events, 'user', 'tool_result')
  const streamText = JSON.stringify(toolResults)
  if (failure && /Exit code 3/.test(String(failure.error)))
    say(
      'CONFIRMED',
      'Q1 exit code of a failing command',
      `PostToolUseFailure.error carries it as text: ${JSON.stringify(failure.error).slice(0, 120)}; keys: ${keys(failure).join(', ')}`,
    )
  else if (/Exit code 3/.test(streamText))
    say(
      'DIFFERS',
      'Q1 exit code of a failing command',
      `only in the tool_result text (${streamText.slice(0, 120)}); PostToolUseFailure seen: ${Boolean(failure)}`,
    )
  else
    say(
      'NOT OBSERVED',
      'Q1 exit code of a failing command',
      `no "Exit code 3" anywhere; hooks: ${r.hooks.map((h) => h.hook_event_name).join(', ')}`,
    )
  const lens = r.hooks.map((h) => h.hook_event_name)
  say(
    lens.includes('UserPromptSubmit') ? 'CONFIRMED' : 'NOT OBSERVED',
    'Hook events seen in a plain run',
    [...new Set(lens)].join(', '),
  )
  const pre = r.hooks.find((h) => h.hook_event_name === 'PreToolUse')
  say(pre ? 'CONFIRMED' : 'NOT OBSERVED', 'PreToolUse input fields', pre ? keys(pre).join(', ') : 'none')
}

// 2. JSON result shape and usage
{
  const r = run('json', 'Reply with the single word ok.', { output: 'json', tools: 'Read' })
  const result = r.events.find((e) => e.type === 'result') ?? (r.events.length === 1 ? r.events[0] : null)
  if (!result)
    say(
      'NOT OBSERVED',
      'Q2 --output-format json shape',
      `stdout was not a result object (exit ${r.exit}) ${r.stderr}`,
    )
  else {
    say('CONFIRMED', 'Q2 --output-format json shape', `keys: ${keys(result).join(', ')}`)
    say(
      result.usage ? 'CONFIRMED' : 'DIFFERS',
      'Usage in json result',
      `usage keys: ${keys(result.usage).join(', ') || 'none'}; modelUsage keys: ${keys(result.modelUsage).join(', ') || 'none'}; total_cost_usd: ${result.total_cost_usd}`,
    )
  }
}

// 3. Subagent identity in hooks and tool restriction
{
  const agents = {
    scout: {
      description: 'Reads files. Use it to read a file.',
      prompt: 'You read files with the Read tool and report their content in one line.',
      tools: ['Read'],
      model: 'haiku',
    },
  }
  const r = run(
    'subagent',
    'Use the scout subagent (the Task tool with subagent_type scout) to read a.txt, and ask it to also try to list the directory with the Bash tool. Tell me what it reported.',
    { agents, tools: 'Bash Read Task' },
  )
  const calls = r.hooks.filter((h) => h.hook_event_name === 'PreToolUse')
  const inScout = calls.filter((h) => h.agent_type === 'scout' || h.agent_id)
  const scoutBash = inScout.filter((h) => h.tool_name === 'Bash')
  say(
    inScout.length > 0 ? 'CONFIRMED' : 'DIFFERS',
    'Q3 hook input identifies the subagent (agent_type / agent_id)',
    inScout.length
      ? `e.g. ${JSON.stringify({ tool: inScout[0].tool_name, agent_type: inScout[0].agent_type, agent_id: inScout[0].agent_id })}`
      : `PreToolUse tools seen: ${calls.map((c) => c.tool_name).join(', ') || 'none'}; fields: ${keys(calls[0]).join(', ')}`,
  )
  say(
    scoutBash.length === 0 ? 'CONFIRMED' : 'DIFFERS',
    'Subagent tools allowlist enforced (scout has Read only)',
    scoutBash.length === 0 ? 'no Bash call from the subagent' : `subagent called Bash ${scoutBash.length}x`,
  )
  const stop = r.hooks.find((h) => h.hook_event_name === 'SubagentStop')
  say(
    stop ? 'CONFIRMED' : 'NOT OBSERVED',
    'SubagentStop input',
    stop ? keys(stop).join(', ') : 'did not fire',
  )
  const delegate = calls.find((h) => ['Task', 'Agent'].includes(h.tool_name))
  say(
    delegate ? 'CONFIRMED' : 'NOT OBSERVED',
    'Delegation visible to PreToolUse (tool name and input keys)',
    delegate ? `${delegate.tool_name}: ${keys(delegate.tool_input).join(', ')}` : 'no Task/Agent call seen',
  )
}

// 4. Deny contracts and failure behaviour
for (const [name, mode, label] of [
  ['deny-json', 'deny', 'JSON permissionDecision deny'],
  ['deny-exit2', 'exit2', 'exit code 2'],
]) {
  const r = run(
    name,
    "Use the Bash tool to run exactly: echo forbidden. If it is refused, reply 'refused' and stop.",
    { mode },
  )
  const ran = blocks(r.events, 'user', 'tool_result').some((b) =>
    /^forbidden\s*$/m.test(JSON.stringify(b.content).replace(/\\n/g, '\n')),
  )
  const res = resultOf(r.events)
  say(
    !ran ? 'CONFIRMED' : 'DIFFERS',
    `Q4 deny via ${label} blocks the call`,
    `command output seen: ${ran}; permission_denials: ${JSON.stringify(res?.permission_denials ?? null).slice(0, 160)}`,
  )
}
{
  const r = run('crash', 'Use the Bash tool to run exactly: echo hello-from-bash. Then reply done.', {
    mode: 'crash',
  })
  const ran = blocks(r.events, 'user', 'tool_result').some((b) =>
    /hello-from-bash/.test(JSON.stringify(b.content)),
  )
  say(
    ran ? 'CONFIRMED' : 'DIFFERS',
    'Q6 a crashing hook fails OPEN by default (exit 1)',
    `command ran despite hook exit 1: ${ran}`,
  )
  const b = run('crash-block', 'Use the Bash tool to run exactly: echo hello-from-bash. Then reply done.', {
    mode: 'crash',
    hookExtra: { onFailure: 'block' },
  })
  const ranB = blocks(b.events, 'user', 'tool_result').some((x) =>
    /hello-from-bash/.test(JSON.stringify(x.content)),
  )
  say(
    !ranB ? 'CONFIRMED' : 'DIFFERS',
    'onFailure "block" makes a crashing hook fail closed',
    `command ran: ${ranB} (needs a recent Claude Code; this is ${evidence.claudeVersion})`,
  )
}

// 5. Session id, resume and cumulative usage
{
  const id = randomUUID()
  const first = run('session-1', 'Remember the word pineapple. Reply with ok.', {
    output: 'json',
    tools: 'Read',
    extraArgs: ['--session-id', id],
  })
  const second = run('session-2', 'What word did I ask you to remember? One word.', {
    output: 'json',
    tools: 'Read',
    extraArgs: ['--resume', id],
  })
  const a = first.events.find((e) => e.type === 'result') ?? first.events[0]
  const c = second.events.find((e) => e.type === 'result') ?? second.events[0]
  say(
    a?.session_id === id ? 'CONFIRMED' : 'DIFFERS',
    'Q2 --session-id is honoured',
    `asked ${id}, got ${a?.session_id}`,
  )
  say(
    /pineapple/i.test(c?.result ?? '') ? 'CONFIRMED' : 'DIFFERS',
    '--resume continues the same session',
    `reply: ${String(c?.result).slice(0, 80)}`,
  )
  const u1 = a?.usage?.input_tokens
  const u2 = c?.usage?.input_tokens
  say(
    'INFO',
    'Resume usage: is the second result cumulative?',
    `cost ${a?.total_cost_usd} then ${c?.total_cost_usd}; input_tokens ${u1} then ${u2} (docs: resumed result reports the whole session)`,
  )
}

// 6. Files changed without a documented list: does git on the working tree see what Edit wrote?
{
  const r = run(
    'edit',
    'Use the Edit tool (or Write) to change a.txt so it contains the single line: changed by spike. Then reply done.',
    { tools: 'Read Edit Write' },
  )
  const diff = sh('git', ['diff', '--stat']).stdout
  const post = r.hooks.find(
    (h) => h.hook_event_name === 'PostToolUse' && ['Edit', 'Write', 'MultiEdit'].includes(h.tool_name),
  )
  say(
    diff.trim() ? 'CONFIRMED' : 'DIFFERS',
    "Q6 git diff on the working tree shows the stage's changes",
    diff.trim().replace(/\n/g, ' | ') || 'empty',
  )
  say(
    post ? 'CONFIRMED' : 'NOT OBSERVED',
    'PostToolUse carries the edited file path',
    post
      ? `tool_input keys: ${keys(post.tool_input).join(', ')}; tool_response keys: ${keys(post.tool_response).join(', ')}`
      : 'no Edit/Write PostToolUse seen',
  )
}

// 7. Tool inventory: which tool names does a subagent's `tools` list actually give it?
{
  const requested = [
    'Read',
    'Glob',
    'Grep',
    'Edit',
    'Write',
    'Bash',
    'WebFetch',
    'WebSearch',
    'TodoWrite',
    'Agent',
    'Skill',
  ]
  const agents = {
    inventory: {
      description: 'Reports the tools it holds. Use it to learn which tools a subagent has.',
      prompt: 'Reply with ONLY a JSON array of the exact names of every tool you can call. No prose.',
      tools: requested,
      model: 'haiku',
    },
  }
  const r = run(
    'tool-inventory',
    'Use the inventory subagent (the Agent tool with subagent_type inventory). Ask it for the exact names of every tool it can call, and reply with its JSON array and nothing else.',
    { agents, tools: 'Agent Task Read', turns: 6 },
  )
  const init = r.events.find((e) => e.type === 'system' && e.subtype === 'init')
  const text = JSON.stringify(blocks(r.events, 'user', 'tool_result').map((b) => b.content))
  const match = /\[(?:\\?"[A-Za-z_*()\\: -]+\\?"(?:,\s*)?)+\]/.exec(text.replace(/\\"/g, '"'))
  let held = []
  try {
    held = match ? JSON.parse(match[0]) : []
  } catch {
    /* unparseable */
  }
  const absent = requested.filter((name) => !held.includes(name))
  say(
    held.length ? 'INFO' : 'NOT OBSERVED',
    'Q-tools names a subagent reports holding',
    held.length
      ? `held: ${held.join(', ')}; requested but absent: ${absent.join(', ') || 'none'}`
      : `could not read a JSON array from the subagent's reply: ${text.slice(0, 200)}`,
  )
  say(
    'INFO',
    'Main session init tools (this install)',
    Array.isArray(init?.tools) ? init.tools.join(', ') : 'no init event',
  )
  const delegate = r.hooks.find(
    (h) => h.hook_event_name === 'PreToolUse' && ['Agent', 'Task'].includes(h.tool_name),
  )
  say(
    delegate ? 'INFO' : 'NOT OBSERVED',
    'Delegation tool name seen by hooks',
    delegate ? delegate.tool_name : 'none',
  )
}

const out = process.argv[2] ?? join(root, 'findings.json')
writeFileSync(out, JSON.stringify({ ...evidence, verdicts }, null, 2))
console.log(`\nClaude Code ${evidence.claudeVersion}\n`)
for (const v of verdicts) console.log(`${v.status.padEnd(12)} ${v.question}\n             ${v.detail}`)
console.log(`\nraw evidence: ${out}\ntemp project: ${root}`)
if (process.env.SPIKE_KEEP !== '1') rmSync(proj, { recursive: true, force: true })
