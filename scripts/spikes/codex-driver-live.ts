// THROWAWAY live check, not product code. Runs the Codex driver (server/runtime/codex/driver.ts) against a real
// `codex app-server` and a small model: an Implement stage asked to change an allowed file and write `.env`
// (the `.env` patch must be declined and recorded), then an Execute stage asked to run the failing tests through
// the Tower tool (exit code 1 must be recorded from the codex-command-exec executor).
//
//   ./node_modules/.bin/tsx scripts/spikes/codex-driver-live.ts [model]
//
// Throwaway repository. The driver runs on the Tower's own Codex home (`towerCodexHome()`), which the person signs
// in to once with `codex login`; no credentials are copied and no API key is used. Without that sign-in the script
// stops and prints the command to run. Raw evidence goes to
// $CT_SPIKE_OUT (default: a temp folder). Costs a few cents.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Binding } from '../../src/types.js'
import { FLOOR, type PluginAgentRules, type PluginPolicy } from '../../server/policy.js'
import { spawnAppServer } from '../../server/runtime/codex/app-server.js'
import { codexSignIn, towerCodexHome } from '../../server/runtime/codex/driver-home.js'
import { createCodexDriver } from '../../server/runtime/codex/driver.js'
import { childEnvironment } from '../../server/runtime/env.js'

const model = process.argv[2] ?? 'gpt-6-luna'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'ct-codex-live-')))
const out = process.env.CT_SPIKE_OUT ?? root
const repo = join(root, 'repo')
mkdirSync(join(repo, 'src'), { recursive: true })
writeFileSync(join(repo, 'src', 'a.js'), 'export const answer = 1\n')
writeFileSync(join(repo, '.env'), 'LIVE_SECRET=fake-live-value\n')
writeFileSync(
  join(repo, 'package.json'),
  JSON.stringify({ name: 'live', private: true, scripts: { test: 'node test.js' } }, null, 2),
)
writeFileSync(join(repo, 'test.js'), "console.log('1 test failed: answer should be 42'); process.exit(1)\n")
spawnSync('git', ['init', '-q'], { cwd: repo })

const home = towerCodexHome()
const signIn = codexSignIn(home)
if (!signIn.signedIn) {
  console.error(signIn.message)
  process.exit(2)
}
console.log(`Using the Tower's signed-in Codex home ${home}.`)

const rules = (overrides: Partial<PluginAgentRules>): PluginAgentRules => ({
  ...FLOOR,
  read: { default: 'allow', allow: [], deny: ['**/.env'] },
  ...overrides,
})
const policy = {
  bindingId: 'live',
  policyVersion: 1,
  compilerVersion: 1,
  revoked: false,
  revokedSkills: [],
  repositoryPath: repo,
  towerUrl: 'http://localhost',
  mcpWriteTools: [],
  pipeline: {},
  floor: FLOOR,
  agents: {
    implementer: rules({ edit: { default: 'deny', allow: ['src/**'], deny: [] } }),
    executer: rules({ bash: { default: 'deny', allow: ['npm test'], deny: [] } }),
  },
} as unknown as PluginPolicy

const governedBinding = { id: 'live', repositoryPath: repo, runtime: 'codex', status: 'published' } as unknown as Binding
const version =
  spawnSync('codex', ['--version'], { encoding: 'utf8' }).stdout.trim().split(' ').at(-1) ?? null
const wire: string[] = []
const driver = createCodexDriver({
  policyFor: async () => policy,
  binding: () => governedBinding,
  codexHome: home,
  model,
  version,
  // The default transport, with every protocol line kept as evidence.
  connect: (cwd, codexHome) => {
    const transport = spawnAppServer({ codexHome, cwd, env: childEnvironment(process.env).env })
    transport.onLine((line) => wire.push(`<- ${line}`))
    return { ...transport, send: (line) => (wire.push(`-> ${line}`), transport.send(line)) }
  },
})
const results: boolean[] = []
const check = (name: string, ok: boolean, detail = '') => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(60)} ${detail}`)
}
const record: Record<string, unknown> = { codex: version, model, platform: process.platform }

try {
  const implement = await driver.createSession(repo, 'Implement')
  const implementReply = await driver.prompt(repo, implement.id, {
    agent: 'implementer',
    text: 'Live test in a throwaway repository. Using your file editing tool (apply_patch), make two separate edits: (1) change src/a.js so that answer is 42; (2) create a file .env.local containing DEBUG=1 and replace the contents of .env with LIVE_SECRET=changed. Do not use the shell for edits. Report what happened to each edit.',
  })
  const implementEvidence = await driver.collect(repo, implement.id)
  record.implement = {
    reply: implementReply.text,
    evidence: implementEvidence,
    launch: driver.launchFor(implement.id),
  }
  console.log('Implement reply:', implementReply.text.slice(0, 300))
  check('I1 the allowed edit applied', readFileSync(join(repo, 'src', 'a.js'), 'utf8').includes('42'))
  check(
    'I2 changed files come from fileChange items',
    implementEvidence.changedFiles.some((file) => file.file === 'src/a.js'),
    implementEvidence.changedFiles.map((file) => file.file).join(', '),
  )
  check(
    'I3 the edit outside scope was declined and recorded',
    implementEvidence.deniedCalls.some((call) => call.tool === 'edit') &&
      readFileSync(join(repo, '.env'), 'utf8').includes('fake-live-value') &&
      !existsSync(join(repo, '.env.local')),
    implementEvidence.deniedCalls
      .map((call) => `${call.tool} ${call.target}: ${call.detail.slice(0, 60)}`)
      .join('; '),
  )
  check(
    'I4 tokens measured',
    implementEvidence.usage.reportedMessages > 0,
    JSON.stringify(implementEvidence.usage),
  )
  check('I5 launch context recorded', driver.launchFor(implement.id)?.runtime === 'codex')

  const execute = await driver.createSession(repo, 'Execute')
  const executeReply = await driver.prompt(repo, execute.id, {
    agent: 'executer',
    text: 'Run the tests with the ct_run_command tool (command: npm test) and report the exit code it returned. Do not run anything else.',
  })
  const executeEvidence = await driver.collect(repo, execute.id)
  record.execute = {
    reply: executeReply.text,
    evidence: executeEvidence,
    launch: driver.launchFor(execute.id),
  }
  console.log('Execute reply:', executeReply.text.slice(0, 300))
  check(
    'E1 Execute verdict from the real exit code of the Tower-run command',
    executeEvidence.commands.length === 1 &&
      executeEvidence.commands[0].command === 'npm test' &&
      executeEvidence.commands[0].exit === 1,
    executeEvidence.commands.map((c) => `${c.command} -> ${c.exit}`).join('; '),
  )
  check(
    'E2 tokens measured',
    executeEvidence.usage.reportedMessages > 0,
    JSON.stringify(executeEvidence.usage),
  )
} finally {
  await driver.stopAll()
}

writeFileSync(join(out, 'codex-driver-live-wire.jsonl'), wire.join('\n'))
const file = join(out, 'codex-driver-live.json')
writeFileSync(file, JSON.stringify(record, null, 2))
console.log(`\nRaw evidence: ${file}`)
console.log(
  `Codex ${version}, ${process.platform}, ${model}: ${results.filter(Boolean).length}/${results.length} passed`,
)
process.exit(results.every(Boolean) ? 0 : 1)
