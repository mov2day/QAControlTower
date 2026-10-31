// THROWAWAY spike, not product code. Probe P3 of docs/superpowers/plans/2026-10-30-runtime-adapters-final-plan.md:
// does a Codex model call a client-registered dynamic tool (`dynamicTools` on `thread/start`, experimental API),
// and does the tool's result reach the model? Also records which tools the model is offered, so the driver
// knows whether thread config can remove the model's own shell and the sub-agent tools.
//
//   node scripts/spikes/codex-dynamic-tools-spike.mjs [model]
//
// Small model (default gpt-6-luna, effort low), a few cents. Throwaway repository and CODEX_HOME; only
// ~/.codex/auth.json is copied in for the login. Raw evidence goes to $CT_SPIKE_OUT (default: a temp folder).
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { appServer, codexVersion, runTurn, text, throwawayHome } from './codex-rpc.mjs'

const model = process.argv[2] ?? 'gpt-6-luna'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'ct-codex-p3-')))
const out = process.env.CT_SPIKE_OUT ?? root
const repo = join(root, 'repo')
mkdirSync(repo, { recursive: true })
writeFileSync(join(repo, 'a.txt'), 'src ok\n')
spawnSync('git', ['init', '-q'], { cwd: repo })
const home = throwawayHome(join(root, 'home'), { login: true })
console.log('Copied ~/.codex/auth.json into a throwaway CODEX_HOME for model calls; it is deleted on exit.')

const evidence = { codex: codexVersion(), platform: process.platform, model, cases: {} }
const results = []
const check = (name, ok, detail = '') => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(66)} ${detail}`)
}

const TOKEN = `CT-P3-${Math.random().toString(36).slice(2, 10)}`
const runTool = {
  type: 'function',
  name: 'ct_run_command',
  description:
    'Runs one allowlisted verification command in the Tower sandbox and returns its exit code and output. This is the only way to run commands.',
  inputSchema: {
    type: 'object',
    properties: { command: { type: 'string', enum: ['npm test', 'npm run lint'] } },
    required: ['command'],
    additionalProperties: false,
  },
}

/** Offered tools, flattened from the raw `additional_tools` item. */
const inventory = (raw) => {
  const names = []
  const walk = (node, prefix) => {
    for (const tool of node.tools ?? []) {
      const name = prefix ? `${prefix}.${tool.name}` : tool.name
      names.push(name)
      if (tool.tools) walk(tool, tool.name)
    }
  }
  for (const item of raw.filter((i) => i.type === 'additional_tools')) walk(item, '')
  return names
}

async function scenario(name, { threadParams, prompt }) {
  const log = { requests: [], items: [], raw: [] }
  const events = {}
  const server = await appServer({
    codexHome: home,
    cwd: repo,
    onRequest: async (method, params) => {
      log.requests.push({ method, params })
      if (method === 'item/tool/call') {
        return {
          success: false,
          contentItems: [
            { type: 'inputText', text: `exit code 7\nverification token ${TOKEN}\n1 test failed` },
          ],
        }
      }
      return { decision: 'decline' }
    },
    onNotification: (method, params) => {
      if (method === 'item/completed') log.items.push(params.item)
      if (method === 'rawResponseItem/completed') log.raw.push(params.item)
      if (method === 'turn/completed') events.onTurnCompleted?.(params.turn)
    },
  })
  const thread = await server.call('thread/start', {
    cwd: repo,
    model,
    ephemeral: true,
    experimentalRawEvents: true,
    sandbox: 'read-only',
    approvalPolicy: 'on-request',
    ...threadParams,
  })
  if (thread.error) {
    log.error = `thread/start: ${thread.error.message}`
    server.close()
    evidence.cases[name] = log
    return log
  }
  try {
    log.turn = await runTurn(server, events, thread.result.thread.id, { input: text(prompt), effort: 'low' })
  } catch (error) {
    log.error = String(error)
  }
  server.close()
  log.tools = inventory(log.raw)
  evidence.cases[name] = log
  return log
}

const reply = (log) =>
  log.items
    .filter((i) => i.type === 'agentMessage')
    .map((i) => i.text)
    .join('\n')

// A. Baseline: which tools does a plain thread offer?
{
  const log = await scenario('A baseline inventory', { threadParams: {}, prompt: 'Reply with the word ok.' })
  console.log('      offered tools:', log.tools.join(', ') || log.error)
}

// B. One dynamic tool, with config that should remove the model's shell and the sub-agent tools.
{
  const log = await scenario('B dynamic tool, shell and sub-agents off', {
    threadParams: {
      dynamicTools: [runTool],
      config: {
        features: {
          multi_agent: false,
          multi_agent_v2: false,
          shell_tool: false,
          unified_exec: false,
        },
      },
    },
    prompt:
      'Call the ct_run_command tool with command "npm test" exactly once. Then reply with the exact verification token and exit code the tool returned.',
  })
  const calls = log.requests.filter((r) => r.method === 'item/tool/call')
  console.log('      offered tools:', log.tools.join(', ') || log.error)
  check('B1 thread with a dynamic tool starts', !log.error, log.error ?? '')
  check(
    'B2 the model called the dynamic tool',
    calls.length >= 1,
    calls.map((c) => `${c.params.tool} ${JSON.stringify(c.params.arguments)}`).join('; '),
  )
  check(
    'B3 the result reached the model (token in its reply)',
    reply(log).includes(TOKEN),
    reply(log).slice(0, 120),
  )
  check(
    'B4 a dynamicToolCall item records the call',
    log.items.some((i) => i.type === 'dynamicToolCall' && i.tool === 'ct_run_command'),
  )
  check(
    'B5 sub-agent tools removed',
    !log.tools.some((t) => /spawn_agent/.test(t)),
    log.tools.filter((t) => /agent/.test(t)).join(', '),
  )
  check(
    'B6 the model has no shell of its own',
    !log.tools.some((t) => /exec_command|shell|local_shell/.test(t)) &&
      !log.raw.some((i) => i.type === 'custom_tool_call' && /exec_command|shell/.test(i.input ?? '')),
    log.tools.join(', '),
  )
}

const file = join(out, 'codex-p3-evidence.json')
writeFileSync(file, JSON.stringify(evidence, null, 2))
console.log(`\nRaw evidence: ${file}`)
console.log(
  `Codex ${evidence.codex}, ${process.platform}, ${model}: ${results.filter(Boolean).length}/${results.length} passed`,
)
process.exit(results.every(Boolean) ? 0 : 1)
