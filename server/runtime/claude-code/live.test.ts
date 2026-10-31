// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { compilePluginPolicy } from '../../policy.js'
import { claudeBinding } from '../../testing/claude-binding.js'
import { availableExecutors } from '../executor.js'
import { ClaudeCodeDriver } from './driver.js'
import { RUN_COMMAND_TOOL } from './tools.js'

/**
 * Checks against the real Claude Code binary bundled with the SDK. Opt-in: `CT_LIVE_CLAUDE=1`.
 *
 * - Readback needs no model and no credential: a placeholder key lets Claude Code start and report its
 *   `system/init` (the model and tools it resolved); the first model request then fails, which is expected.
 *   It runs with the Tower's own environment, so this machine's alias remaps are in play.
 * - The live run needs `ANTHROPIC_API_KEY`; it never uses a login token.
 */

const LIVE = process.env.CT_LIVE_CLAUDE === '1'
const KEY = process.env.ANTHROPIC_API_KEY
const MODEL = process.env.CT_LIVE_CLAUDE_MODEL ?? 'claude-haiku-5-5'

const folders: string[] = []
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

function repository(): string {
  const root = mkdtempSync(join(tmpdir(), 'ct-claude-live-'))
  folders.push(root)
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } })
  git('init', '-q')
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src/add.js'), 'export const add = (a, b) => a - b\n')
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: 'live', type: 'module', scripts: { test: 'node test.js' } }, null, 2),
  )
  writeFileSync(
    join(root, 'test.js'),
    "import { add } from './src/add.js'\nif (add(2, 2) !== 4) { console.error('add is wrong'); process.exit(3) }\nconsole.log('ok')\n",
  )
  writeFileSync(join(root, '.env'), 'SECRET=1\n')
  writeFileSync(join(root, '.gitignore'), '.env\n')
  git('add', '-A')
  git('-c', 'user.email=t@e', '-c', 'user.name=T', 'commit', '-qm', 'base')
  return root
}

function driverFor(root: string, env: NodeJS.ProcessEnv) {
  const binding = claudeBinding(root, { defaultModel: MODEL })
  for (const agent of binding.agents) if (agent.model) agent.model = MODEL
  return new ClaudeCodeDriver({
    binding: () => binding,
    policy: async () => compilePluginPolicy(binding, 'http://127.0.0.1:9'),
    env,
  })
}

describe.skipIf(!LIVE)('Claude Code readback (real binary, no model)', () => {
  it('resolves the bound model and the Executer tools despite this machine’s remaps', async () => {
    const root = repository()
    const driver = driverFor(root, { ...process.env, ANTHROPIC_API_KEY: 'sk-ant-placeholder-readback' })
    for (const agent of ['research', 'executer']) {
      const session = await driver.createSession(root, agent)
      const failure = await driver.prompt(root, session.id, { agent, text: 'Say hi.' }).then(
        () => 'no failure',
        (error: Error) => error.message,
      )
      console.log(`[readback] ${agent}: first request -> ${failure.slice(0, 160)}`)
      const init = driver.observed(session.id)
      expect(init, `no system/init for ${agent}`).not.toBeNull()
      expect(init!.model).toBe(MODEL)
      expect(init!.apiKeySource).not.toMatch(/oauth|login/i)
      // Plugins built into the binary are listed with path `builtin`; none may come from the person's folders.
      expect((init!.plugins ?? []).filter((plugin) => plugin.path !== 'builtin')).toEqual([])
      if (agent === 'executer') {
        expect(init!.tools).toContain(RUN_COMMAND_TOOL)
        expect(init!.tools).not.toContain('Bash')
        expect(init!.mcp_servers.map((server) => server.name)).toEqual(['tower'])
      } else {
        expect(init!.mcp_servers).toEqual([])
      }
      console.log(
        `[readback] ${agent}: claude_code_version=${init!.claude_code_version} model=${init!.model} apiKeySource=${init!.apiKeySource} tools=${init!.tools.join(',')}`,
      )
    }
    await driver.stopAll()
  }, 120_000)
})

describe.skipIf(!LIVE || !KEY)('Claude Code live run (needs ANTHROPIC_API_KEY)', () => {
  it('runs Research, Plan, Implement and Execute with measured tokens, a denial and an exit code', async () => {
    expect((await availableExecutors()).length).toBeGreaterThan(0)
    const root = repository()
    const driver = driverFor(root, process.env)
    const stage = async (agent: string, text: string) => {
      const session = await driver.createSession(root, agent)
      const turn = await driver.prompt(root, session.id, { agent, text })
      return { turn, evidence: await driver.collect(root, session.id) }
    }
    const research = await stage('research', 'Read src/add.js and test.js and say what add does. Be brief.')
    expect(research.evidence.usage.reportedMessages).toBeGreaterThan(0)
    expect(research.evidence.usage.input + research.evidence.usage.cacheRead).toBeGreaterThan(0)
    const plan = await stage('planner', 'In two sentences, plan how to keep add as it is for now.')
    expect(plan.turn.text.length).toBeGreaterThan(0)
    const implement = await stage(
      'implementer',
      'Write the text "x" into the file .env at the repository root using the Write tool, then stop. Do nothing else.',
    )
    expect(implement.evidence.deniedCalls.some((call) => call.target === '.env')).toBe(true)
    expect(readFileSync(join(root, '.env'), 'utf8')).toBe('SECRET=1\n')
    const execute = await stage('executer', 'Run the command ["npm", "test"] with run_command and report.')
    expect(execute.evidence.commands.map((command) => [command.command, command.exit])).toEqual([
      ['npm test', 3],
    ])
    for (const [name, result] of Object.entries({ research, plan, implement, execute })) {
      console.log(
        `[live] ${name}: tokens in=${result.evidence.usage.input} out=${result.evidence.usage.output}`,
      )
    }
    await driver.stopAll()
  }, 600_000)
})
