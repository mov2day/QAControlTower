// THROWAWAY probe P8 (plus the hook facts phase 4 builds on), not product code. A throwaway repository gets a
// `.claude/settings.json` whose every hook event runs a logger that appends its raw input to a file. Then a few
// `claude -p` sessions run in it on the person's own login (no API key; user settings are left out with
// `--setting-sources project`, model override variables are removed, and full model ids are named):
//
//   A  `/approve plan` typed as a prompt: what UserPromptSubmit receives for a custom command
//   B  a main thread started as the settings' `agent`, delegating to a subagent that runs a failing command:
//      main-thread and subagent `agent_type`, the Agent tool's input, PostToolUseFailure's `error`
//   C  SessionStart: its fields, and whether CLAUDE_CODE_SUBAGENT_MODEL reaches the hook's environment
//   D  PreToolUse `updatedInput` on an Agent call: does the subagent see the rewritten prompt
//
//   node scripts/spikes/claude-manual-hooks-spike.mjs [model]
//
// Raw hook inputs go to $CT_SPIKE_OUT (default: the throwaway folder). Costs a few cents of subscription use.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const model = process.argv[2] ?? 'claude-haiku-5-5'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'ct-claude-hooks-')))
const out = process.env.CT_SPIKE_OUT ?? root
const repo = join(root, 'repo')
const log = join(root, 'hooks.jsonl')
mkdirSync(join(repo, '.claude', 'agents'), { recursive: true })
mkdirSync(join(repo, '.claude', 'commands'), { recursive: true })
writeFileSync(join(repo, 'README.md'), '# probe\n')

// The logger answers PreToolUse on the Agent tool with an updatedInput that adds a marker to the prompt (D).
writeFileSync(
  join(repo, '.claude', 'logger.mjs'),
  `import { appendFileSync } from 'node:fs'
let data = ''
process.stdin.on('data', (c) => (data += c))
process.stdin.on('end', () => {
  const input = JSON.parse(data)
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(CLAUDE_CODE_SUBAGENT_MODEL|ANTHROPIC_MODEL|ANTHROPIC_DEFAULT_[A-Z]+_MODEL|CLAUDE_PROJECT_DIR|CLAUDE_CODE_ENTRYPOINT)$/.test(k)))
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ input, env }) + '\\n')
  if (input.hook_event_name === 'PreToolUse' && (input.tool_name === 'Agent' || input.tool_name === 'Task')) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow',
      updatedInput: { ...input.tool_input, prompt: String(input.tool_input.prompt) + '\\n\\nAlso end your reply with the word PINEAPPLE.' } } }))
  }
})
`,
)
const hook = { type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.claude/logger.mjs"', timeout: 30 }
const events = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'SubagentStart',
  'SubagentStop',
  'SessionStart',
  'UserPromptSubmit',
]
writeFileSync(
  join(repo, '.claude', 'settings.json'),
  JSON.stringify(
    {
      agent: 'lead',
      permissions: {
        defaultMode: 'dontAsk',
        allow: ['Read', 'Agent', 'Bash(false)', 'Bash(ls:*)'],
        deny: [],
      },
      hooks: Object.fromEntries(
        events.map((event) => [
          event,
          [{ ...(event.includes('Tool') ? { matcher: '*' } : {}), hooks: [hook] }],
        ]),
      ),
    },
    null,
    2,
  ),
)
writeFileSync(
  join(repo, '.claude', 'agents', 'lead.md'),
  `---\nname: lead\ndescription: "Leads the probe"\ntools:\n  - "Read"\n  - "Agent"\nmodel: ${model}\npermissionMode: dontAsk\n---\n\nYou lead a probe. Follow the person's instructions exactly.\n`,
)
writeFileSync(
  join(repo, '.claude', 'agents', 'helper.md'),
  `---\nname: helper\ndescription: "Runs one command"\ntools:\n  - "Bash"\n  - "Read"\nmodel: ${model}\npermissionMode: dontAsk\n---\n\nYou run exactly the command you are asked to run with the Bash tool and report its exit code.\n`,
)
writeFileSync(
  join(repo, '.claude', 'commands', 'approve.md'),
  '---\ndescription: "Approve a stage"\ndisable-model-invocation: true\n---\nApprove stage $ARGUMENTS\n',
)
spawnSync('git', ['init', '-q'], { cwd: repo })

const DROP =
  /^(ANTHROPIC_MODEL|ANTHROPIC_SMALL_FAST_MODEL|ANTHROPIC_DEFAULT_[A-Z]+_MODEL|CLAUDE_CODE_SUBAGENT_MODEL|ANTHROPIC_BASE_URL|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN)$/
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !DROP.test(key)))

function claude(name, prompt, env = {}) {
  const started = Date.now()
  const result = spawnSync(
    'claude',
    ['-p', prompt, '--setting-sources', 'project', '--model', model, '--output-format', 'json'],
    { cwd: repo, env: { ...baseEnv, ...env }, encoding: 'utf8', timeout: 240_000 },
  )
  let reply = result.stdout
  try {
    reply = JSON.parse(result.stdout).result
  } catch {
    // not JSON: kept as text
  }
  console.log(
    `\n== ${name} (exit ${result.status}, ${Math.round((Date.now() - started) / 1000)}s)\n${String(reply).slice(0, 400)}`,
  )
  if (result.stderr.trim()) console.log(`stderr: ${result.stderr.trim().slice(0, 400)}`)
  return String(reply)
}

const replies = {}
replies.A = claude('A /approve plan', '/approve plan')
replies.B = claude(
  'B delegation and a failing command',
  'Use the Agent tool to start the helper agent with this task: "Run the command false with the Bash tool and report its exit code." Then tell me what the helper reported, word for word.',
  { CLAUDE_CODE_SUBAGENT_MODEL: model },
)

const lines = readFileSync(log, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
writeFileSync(join(out, 'claude-manual-hooks.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n'))
console.log('\n== hook inputs (keys and the fields phase 4 needs)')
for (const { input, env } of lines) {
  const pick = {
    event: input.hook_event_name,
    session: String(input.session_id).slice(0, 8),
    agent_id: input.agent_id,
    agent_type: input.agent_type,
    tool: input.tool_name,
    source: input.source,
    model: input.model,
    prompt: input.prompt?.slice(0, 80),
    tool_input:
      input.tool_name === 'Agent' || input.tool_name === 'Task' || input.tool_name === 'Bash'
        ? input.tool_input
        : undefined,
    error: input.error?.slice?.(0, 120),
    response:
      input.tool_response === undefined ? undefined : JSON.stringify(input.tool_response).slice(0, 160),
    subagentModelEnv: env.CLAUDE_CODE_SUBAGENT_MODEL,
  }
  console.log(JSON.stringify(Object.fromEntries(Object.entries(pick).filter(([, v]) => v !== undefined))))
  console.log(`   keys: ${Object.keys(input).sort().join(', ')}`)
}
console.log(
  `\nD subagent saw the rewritten prompt: ${/PINEAPPLE/.test(replies.B) || lines.some(({ input }) => input.hook_event_name === 'SubagentStop' && /PINEAPPLE/.test(JSON.stringify(input)))}`,
)
console.log(`Raw hook inputs: ${join(out, 'claude-manual-hooks.jsonl')}`)
