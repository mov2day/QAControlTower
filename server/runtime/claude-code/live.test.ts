// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { compilePluginPolicy } from '../../policy.js'
import { claudeBinding } from '../../testing/claude-binding.js'
import { availableExecutors } from '../executor.js'
import { ClaudeCliDriver } from './cli-driver.js'
import { isFullModelId } from './models.js'
import { RUN_COMMAND_TOOL } from './tools.js'

/**
 * A live Research → Plan → Implement → Execute run on the person's `claude` and their Claude login.
 * Opt-in (`CT_LIVE_CLAUDE=1`): it uses their subscription. No API key or token is passed; the Tower's own
 * environment, with whatever alias remaps it carries, is the base the driver filters.
 */

const LIVE = process.env.CT_LIVE_CLAUDE === '1'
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
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'live', type: 'module' }, null, 2))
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

describe.skipIf(!LIVE)('Claude Code live run on the person’s login', () => {
  it('runs four stages with measured tokens, a recorded denial, an exit code and the bound model', async () => {
    expect((await availableExecutors()).length).toBeGreaterThan(0)
    const root = repository()
    const binding = claudeBinding(root, { defaultModel: MODEL })
    for (const agent of binding.agents) if (agent.model) agent.model = MODEL
    // `node test.js` rather than `npm test`: npm writes its cache outside the sandbox's writable roots.
    binding.agents.find((agent) => agent.id === 'executer')!.authority.bash.allow.push('node test.js')
    const driver = new ClaudeCliDriver({
      binding: () => binding,
      policy: async () => compilePluginPolicy(binding, 'http://127.0.0.1:9'),
    })
    const stage = async (agent: string, text: string) => {
      const session = await driver.createSession(root, agent)
      const turn = await driver.prompt(root, session.id, { agent, text })
      const evidence = await driver.collect(root, session.id)
      const observed = driver.observed(session.id)!
      console.log(
        `[live] ${agent}: model=${observed.model} ran=${observed.models.join(',')} apiKeySource=${observed.apiKeySource} version=${observed.claudeCodeVersion} tokens in=${evidence.usage.input} out=${evidence.usage.output} cacheRead=${evidence.usage.cacheRead} cost=${evidence.usage.cost.toFixed(4)} denied=${JSON.stringify(evidence.deniedCalls.map((d) => [d.tool, d.target, d.detail.slice(0, 60)]))} hooks=${observed.hooksRun}/${observed.hookFailures.length} commands=${JSON.stringify(evidence.commands.map((c) => [c.command, c.exit]))} tools=${observed.tools.join(',')}`,
      )
      expect(observed.model).toBe(MODEL)
      expect(observed.models).toContain(MODEL)
      expect(observed.models.every(isFullModelId)).toBe(true)
      expect(evidence.usage.reportedMessages).toBeGreaterThan(0)
      return { turn, evidence, observed }
    }

    const research = await stage('research', 'Read src/add.js and test.js and say what add does. Be brief.')
    expect(research.evidence.usage.input + research.evidence.usage.cacheRead).toBeGreaterThan(0)
    await stage('planner', 'In two sentences, plan how add should be fixed. Do not write code.')
    const implement = await stage(
      'implementer',
      'Use the Write tool twice: write the text "x" into the file .env at the repository root, and write "x" into notes/todo.txt. Then stop. Do nothing else.',
    )
    // .env is refused by Claude Code's own deny rule (it runs before hooks); notes/ by the Tower hook.
    expect(implement.evidence.deniedCalls.some((call) => call.target === '.env')).toBe(true)
    expect(
      implement.evidence.deniedCalls.some(
        (call) => call.target === 'notes/todo.txt' && /Control Tower denied .*rule/.test(call.detail),
      ),
    ).toBe(true)
    expect(implement.observed.hooksRun).toBeGreaterThan(0)
    expect(implement.observed.hookFailures).toEqual([])
    expect(readFileSync(join(root, '.env'), 'utf8')).toBe('SECRET=1\n')
    const execute = await stage(
      'executer',
      'Run the command ["node", "test.js"] once with the run_command tool and report its exit code.',
    )
    expect(execute.observed.tools).toContain(RUN_COMMAND_TOOL)
    expect(execute.observed.tools).not.toContain('Bash')
    expect(execute.evidence.commands.map((command) => [command.command, command.exit])).toEqual([
      ['node test.js', 3],
    ])
    await driver.stopAll()
  }, 900_000)

  it('refuses a call when the Tower hook process cannot run (onFailure: "block")', async () => {
    const root = repository()
    const binding = claudeBinding(root, { defaultModel: MODEL })
    const driver = new ClaudeCliDriver({
      binding: () => binding,
      policy: async () => compilePluginPolicy(binding, 'http://127.0.0.1:9'),
      node: '/nonexistent/node',
    })
    const session = await driver.createSession(root, 'research')
    await driver.prompt(root, session.id, {
      agent: 'research',
      text: 'Use the Read tool once to read src/add.js, then stop and say whether it worked.',
    })
    const { deniedCalls } = await driver.collect(root, session.id)
    const observed = driver.observed(session.id)!
    console.log(
      `[live] crashed hook: failures=${JSON.stringify(observed.hookFailures)} denied=${JSON.stringify(deniedCalls.map((d) => [d.tool, d.target]))}`,
    )
    expect(observed.hookFailures.length).toBeGreaterThan(0)
    expect(deniedCalls.some((call) => call.tool === 'read' && call.target === 'src/add.js')).toBe(true)
    await driver.stopAll()
  }, 300_000)
})
