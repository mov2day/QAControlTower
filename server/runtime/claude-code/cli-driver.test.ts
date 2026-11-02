// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Binding } from '../../../src/types.js'
import { compilePluginPolicy } from '../../policy.js'
import { claudeBinding } from '../../testing/claude-binding.js'
import { FakeClaudeCli, type FakeToolCall } from '../../testing/fake-claude-cli.js'
import { runDriverContract, type ContractHarness } from '../contract.js'
import { MODEL_OVERRIDE_VARIABLES } from '../env.js'
import type { ExecResult, SandboxedExecutor } from '../executor.js'
import type { ChangedFile } from '../types.js'
import type { ChangeTracker } from './baseline.js'
import { ClaudeCliDriver, NO_EXECUTOR, type ClaudeCliDriverOptions } from './cli-driver.js'
import { RUN_COMMAND_TOOL } from './tools.js'

const ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: '/Users/person',
  ANTHROPIC_API_KEY: 'sk-ant-person',
  ANTHROPIC_AUTH_TOKEN: 'person-token',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'other-vendor-model',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000',
  CLAUDE_CODE_SUBAGENT_MODEL: 'other-vendor-model',
}

const execResult = (exitCode: number): ExecResult => ({
  exitCode,
  signal: null,
  stdout: '',
  stderr: '',
  durationMs: 1,
  timedOut: false,
  truncated: false,
  executor: 'tower-seatbelt',
})

function setup(overrides: Partial<ClaudeCliDriverOptions> = {}, exits: Record<string, number> = {}) {
  const cli = new FakeClaudeCli()
  const executor: SandboxedExecutor = {
    id: 'tower-seatbelt',
    run: vi.fn(async (request) => execResult(exits[request.argv.join(' ')] ?? 0)),
  }
  const changed = new Map<string, ChangedFile[]>()
  let pendingChanges: ChangedFile[] = []
  const changes: ChangeTracker = {
    begin: async () => undefined,
    changes: async (_root, key) => changed.get(key) ?? [],
  }
  const bindings = new Map<string, Binding>()
  const bindingOf = (root: string) => {
    if (!bindings.has(root)) {
      const binding = claudeBinding(root)
      // The contract also runs a lint command; the built-in Executer allows tests only.
      binding.agents.find((agent) => agent.id === 'executer')!.authority.bash.allow.push('npm run lint')
      bindings.set(root, binding)
    }
    return bindings.get(root)!
  }
  const driver = new ClaudeCliDriver({
    binding: bindingOf,
    policy: async (root) => compilePluginPolicy(bindingOf(root), 'http://127.0.0.1:9'),
    launch: cli.launch,
    binary: '/opt/claude',
    version: async () => '2.1.310',
    executors: async () => [executor],
    changes,
    env: ENV,
    graceSeconds: 0.05,
    ...overrides,
  })
  const prompt = driver.prompt.bind(driver)
  driver.prompt = async (root, sessionId, request) => {
    changed.set(sessionId, pendingChanges)
    pendingChanges = []
    return prompt(root, sessionId, request)
  }
  return {
    cli,
    driver,
    executor,
    setChanges: (files: ChangedFile[]) => {
      pendingChanges = files
    },
  }
}

function harness(): ContractHarness {
  const { cli, driver, setChanges } = setup({}, { 'npm test': 1, 'npm run lint': 0 })
  let reply = 'finished'
  let failure: string | null = null
  let left: Parameters<ContractHarness['leave']>[0] | null = null
  const original = driver.prompt.bind(driver)
  driver.prompt = async (root, sessionId, request) => {
    const evidence = left ?? {}
    left = null
    const calls: FakeToolCall[] = [
      ...(evidence.commands ?? []).map((c) => ({
        tool: RUN_COMMAND_TOOL,
        input: { argv: c.command.split(' ') },
      })),
      ...(evidence.denied ?? []).map((d) => ({ tool: 'Write', input: { file_path: `${root}/${d.target}` } })),
    ]
    setChanges((evidence.changed ?? []).map((c) => ({ ...c })))
    cli.next({
      text: reply,
      calls,
      ...(evidence.tokens ? { usage: { 'claude-sonnet-5-5': evidence.tokens } } : {}),
      ...(failure ? { error: failure } : {}),
    })
    failure = null
    return original(root, sessionId, request)
  }
  return {
    driver,
    reply: (text) => {
      reply = text
    },
    failNextPrompt: (message) => {
      failure = message
    },
    leave: (evidence) => {
      left = evidence
    },
  }
}

runDriverContract('ClaudeCliDriver', harness)

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

describe('ClaudeCliDriver', () => {
  it("starts claude on the person's login, with no credential, setting source or model remap", async () => {
    const { cli, driver } = setup()
    const session = await driver.createSession('/repo', 'Research')
    await driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })
    const [launch] = cli.launches
    expect(launch.binary).toBe('/opt/claude')
    expect(launch.prompt).toBe('go')
    expect(launch.args[launch.args.indexOf('--setting-sources') + 1]).toBe('')
    expect(launch.args[launch.args.indexOf('--model') + 1]).toBe('claude-sonnet-5-5')
    for (const name of [...MODEL_OVERRIDE_VARIABLES, 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) {
      expect(launch.env).not.toHaveProperty(name)
    }
    expect(driver.observed(session.id)).toMatchObject({ model: 'claude-sonnet-5-5', apiKeySource: 'none' })
    await driver.stopAll()
  })

  it('records a denied write once, with the Tower rule, though Claude Code lists it too', async () => {
    const { cli, driver } = setup()
    cli.next({ calls: [{ tool: 'Edit', input: { file_path: '/repo/.env' } }] })
    const session = await driver.createSession('/repo', 'Implement')
    await driver.prompt('/repo', session.id, { agent: 'implementer', text: 'go' })
    const { deniedCalls } = await driver.collect('/repo', session.id)
    expect(deniedCalls).toHaveLength(1)
    expect(deniedCalls[0]).toMatchObject({ tool: 'edit', target: '.env' })
    expect(deniedCalls[0].detail).toMatch(/rule /)
  })

  it('decides Execute by the exit code the executor returned, not by the reply', async () => {
    const { cli, driver, executor } = setup({}, { 'npm test': 3 })
    cli.next({
      text: 'all good, tests passed',
      calls: [{ tool: RUN_COMMAND_TOOL, input: { argv: ['npm', 'test'] } }],
    })
    const session = await driver.createSession('/repo', 'Execute')
    await driver.prompt('/repo', session.id, { agent: 'executer', text: 'go' })
    expect((await driver.collect('/repo', session.id)).commands).toEqual([
      { command: 'npm test', exit: 3, output: '' },
    ])
    expect(executor.run).toHaveBeenCalledTimes(1)
  })

  it('refuses Execute without a sandboxed executor and never starts claude', async () => {
    const { cli, driver } = setup({ executors: async () => [] })
    const session = await driver.createSession('/repo', 'Execute')
    await expect(driver.prompt('/repo', session.id, { agent: 'executer', text: 'go' })).rejects.toThrow(
      NO_EXECUTOR,
    )
    expect(cli.launches).toEqual([])
  })

  it('refuses an untested Claude Code, an alias model, or a missing policy', async () => {
    const old = setup({ version: async () => '2.1.114' })
    let session = await old.driver.createSession('/repo', 'Research')
    await expect(old.driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })).rejects.toThrow(
      /2\.1\.114/,
    )
    const { driver, cli } = setup()
    session = await driver.createSession('/repo', 'Research')
    await expect(
      driver.prompt('/repo', session.id, { agent: 'research', text: 'go', model: 'sonnet' }),
    ).rejects.toThrow(/not a full Claude model id/)
    expect(cli.launches).toEqual([])
    const unpublished = setup({ policy: async () => null })
    session = await unpublished.driver.createSession('/repo', 'Research')
    await expect(
      unpublished.driver.prompt('/repo', session.id, { agent: 'research', text: 'go' }),
    ).rejects.toThrow(/No published policy/)
  })

  it('fails the stage when the main thread or modelUsage shows another model', async () => {
    const { cli, driver } = setup()
    cli.next({ model: 'other-vendor-model', usage: { 'other-vendor-model': 10 } })
    let session = await driver.createSession('/repo', 'Research')
    await expect(driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })).rejects.toThrow(
      'The stage was bound to claude-sonnet-5-5 but ran on other-vendor-model.',
    )
    expect((await driver.usage('/repo', session.id)).input).toBe(10)
    cli.next({ usage: { 'claude-sonnet-5-5': 5, 'gpt-x': 5 } })
    session = await driver.createSession('/repo', 'Research')
    await expect(driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })).rejects.toThrow(
      /ran on gpt-x/,
    )
  })

  it('sums usage across Claude models, subagents included', async () => {
    const { cli, driver } = setup()
    cli.next({ usage: { 'claude-sonnet-5-5': 100, 'claude-haiku-5-5': 20 } })
    const session = await driver.createSession('/repo', 'Research')
    await driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })
    const usage = await driver.usage('/repo', session.id)
    expect(usage.input).toBe(120)
    expect(usage.reportedMessages).toBe(1)
    expect(driver.observed(session.id)?.models).toEqual(['claude-sonnet-5-5', 'claude-haiku-5-5'])
  })

  it('reports the main-thread model that answered, for the Inspector', async () => {
    const { cli, driver } = setup()
    cli.next({})
    const session = await driver.createSession('/repo', 'Research')
    const reply = await driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })
    expect(reply.observedModel).toBe('claude-sonnet-5-5')
  })

  it('streams observed tool calls with their start and outcome while the stage runs', async () => {
    const { cli, driver } = setup()
    cli.next({
      calls: [
        { tool: 'Read', input: { file_path: 'src/cart.js' } },
        { tool: RUN_COMMAND_TOOL, input: { argv: ['npm', 'test'] } },
      ],
    })
    const events: unknown[] = []
    const session = await driver.createSession('/repo', 'Execute')
    await driver.prompt('/repo', session.id, {
      agent: 'executer',
      text: 'go',
      onToolEvent: (event) => events.push(event),
    })
    expect(events).toMatchObject([
      { tool: 'read', target: 'src/cart.js', status: 'started' },
      { tool: 'read', target: 'src/cart.js', status: 'completed' },
      { tool: RUN_COMMAND_TOOL.toLowerCase(), target: 'npm test', status: 'started' },
      { tool: RUN_COMMAND_TOOL.toLowerCase(), target: 'npm test', status: 'completed' },
    ])
    const [started, completed] = events as { callId: string }[]
    expect(started.callId).toBe(completed.callId)
  })

  it('says why when claude exits without a result', async () => {
    const { cli, driver } = setup()
    cli.next({ crash: 'Not logged in · Please run /login' })
    const session = await driver.createSession('/repo', 'Research')
    await expect(driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })).rejects.toThrow(
      /Not logged in/,
    )
  })

  it('aborts with SIGINT, then SIGTERM, and answers false when nothing runs', async () => {
    const { cli, driver } = setup()
    cli.next({ hang: true })
    const session = await driver.createSession('/repo', 'Research')
    expect(await driver.abort('/repo', session.id)).toBe(false)
    const running = driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })
    await vi.waitFor(() => expect(cli.launches).toHaveLength(1))
    await vi.waitFor(async () => expect(driver.observed(session.id)).not.toBeNull())
    expect(await driver.abort('/repo', session.id)).toBe(true)
    await expect(running).rejects.toThrow(/aborted/)
    expect(cli.launches[0].signals[0]).toBe('SIGINT')
  })

  it('resumes the same Claude Code session on a second prompt', async () => {
    const { cli, driver } = setup()
    const session = await driver.createSession('/repo', 'Plan')
    await driver.prompt('/repo', session.id, { agent: 'planner', text: 'one' })
    await driver.prompt('/repo', session.id, { agent: 'planner', text: 'two' })
    expect(cli.launches[1].args).toContain('--resume')
    expect(cli.launches[1].args).not.toContain('--session-id')
  })

  it('reports files changed in a real repository through the git baseline', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ct-claude-cli-'))
    folders.push(root)
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } })
    git('init', '-q')
    writeFileSync(join(root, 'a.ts'), 'one\n')
    git('add', '-A')
    git('-c', 'user.email=t@e', '-c', 'user.name=T', 'commit', '-qm', 'base')
    const cli = new FakeClaudeCli()
    const driver = new ClaudeCliDriver({
      binding: (path) => claudeBinding(path),
      policy: async (path) => compilePluginPolicy(claudeBinding(path), 'http://127.0.0.1:9'),
      launch: cli.launch,
      binary: '/opt/claude',
      version: async () => '2.1.310',
      env: ENV,
    })
    const session = await driver.createSession(root, 'Implement')
    writeFileSync(join(root, 'a.ts'), 'one\ntwo\n')
    await driver.prompt(root, session.id, { agent: 'implementer', text: 'go' })
    const { changedFiles } = await driver.collect(root, session.id)
    expect(changedFiles.map((file) => [file.file, file.status])).toEqual([['a.ts', 'modified']])
    await driver.stopAll()
  })
})
