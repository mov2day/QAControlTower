// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Binding } from '../../../src/types.js'
import { compilePluginPolicy } from '../../policy.js'
import { claudeBinding } from '../../testing/claude-binding.js'
import { FakeClaudeSdk, type FakeToolCall } from '../../testing/fake-claude-sdk.js'
import { runDriverContract, type ContractHarness } from '../contract.js'
import { MODEL_OVERRIDE_VARIABLES } from '../env.js'
import type { ExecResult, SandboxedExecutor } from '../executor.js'
import type { ChangedFile } from '../types.js'
import type { ChangeTracker } from './baseline.js'
import { ClaudeCodeDriver, NO_EXECUTOR, type ClaudeCodeDriverOptions } from './driver.js'
import { RUN_COMMAND_TOOL } from './tools.js'

const ENV: NodeJS.ProcessEnv = {
  PATH: '/usr/bin:/bin',
  HOME: '/Users/person',
  ANTHROPIC_API_KEY: 'sk-ant-test',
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

function setup(overrides: Partial<ClaudeCodeDriverOptions> = {}, exits: Record<string, number> = {}) {
  const fake = new FakeClaudeSdk()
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
  const driver = new ClaudeCodeDriver({
    binding: bindingOf,
    policy: async (root) => compilePluginPolicy(bindingOf(root), 'http://127.0.0.1:9'),
    sdk: fake.sdk,
    executors: async () => [executor],
    changes,
    env: ENV,
    tempRoot: tmpdir(),
    ...overrides,
  })
  // The scripted tracker reports what the next prompted session is meant to have changed.
  const prompt = driver.prompt.bind(driver)
  driver.prompt = async (root, sessionId, request) => {
    changed.set(sessionId, pendingChanges)
    pendingChanges = []
    return prompt(root, sessionId, request)
  }
  return {
    fake,
    driver,
    executor,
    bindings,
    setChanges: (files: ChangedFile[]) => {
      pendingChanges = files
    },
  }
}

function harness(): ContractHarness {
  const { fake, driver, setChanges } = setup({}, { 'npm test': 1, 'npm run lint': 0 })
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
    fake.next({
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

runDriverContract('ClaudeCodeDriver', harness)

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

describe('ClaudeCodeDriver', () => {
  it("starts Claude Code without the person's settings, model remaps or login", async () => {
    const { fake, driver } = setup()
    const session = await driver.createSession('/repo', 'Research')
    await driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })
    const { options } = fake.calls[0]
    expect(options.settingSources).toEqual([])
    expect(options.model).toBe('claude-sonnet-5-5')
    expect(options.sessionId).toBe(session.id)
    for (const name of MODEL_OVERRIDE_VARIABLES) expect(options.env).not.toHaveProperty(name)
    expect(options.env?.CLAUDE_CONFIG_DIR).not.toContain('/Users/person')
    expect(driver.observed(session.id)?.model).toBe('claude-sonnet-5-5')
    await driver.stopAll()
  })

  it('records a denied write once, with the Tower rule, though Claude Code lists it too', async () => {
    const { fake, driver } = setup()
    fake.next({ calls: [{ tool: 'Edit', input: { file_path: '/repo/.env' } }] })
    const session = await driver.createSession('/repo', 'Implement')
    await driver.prompt('/repo', session.id, { agent: 'implementer', text: 'go' })
    const { deniedCalls } = await driver.collect('/repo', session.id)
    expect(deniedCalls).toHaveLength(1)
    expect(deniedCalls[0]).toMatchObject({ tool: 'edit', target: '.env' })
    expect(deniedCalls[0].detail).toMatch(/rule /)
  })

  it('lists refusals Claude Code made on its own rules, translated', async () => {
    const { fake, driver } = setup()
    const session = await driver.createSession('/repo', 'Implement')
    const prompt = fake.sdk.query
    fake.sdk.query = ((params: Parameters<typeof prompt>[0]) => {
      const query = prompt(params)
      const next = query.next.bind(query)
      query.next = async () => {
        const step = await next()
        if (!step.done && step.value.type === 'result') {
          step.value.permission_denials.push({
            tool_name: 'Bash',
            tool_use_id: 'tu_rule',
            tool_input: { command: 'rm -rf /' },
          })
        }
        return step
      }
      return query
    }) as typeof prompt
    await driver.prompt('/repo', session.id, { agent: 'implementer', text: 'go' })
    expect((await driver.collect('/repo', session.id)).deniedCalls).toEqual([
      expect.objectContaining({ tool: 'bash', target: 'rm -rf /' }),
    ])
  })

  it('decides Execute by the exit code the executor returned', async () => {
    const { fake, driver, executor } = setup({}, { 'npm test': 3 })
    fake.next({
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

  it('refuses Execute without a sandboxed executor and never starts Claude Code', async () => {
    const { fake, driver } = setup({ executors: async () => [] })
    const session = await driver.createSession('/repo', 'Execute')
    await expect(driver.prompt('/repo', session.id, { agent: 'executer', text: 'go' })).rejects.toThrow(
      NO_EXECUTOR,
    )
    expect(fake.calls).toEqual([])
  })

  it('refuses without an API key, with an alias model, or without a policy', async () => {
    const { ANTHROPIC_API_KEY: _key, ...noKey } = ENV
    const keyless = setup({ env: noKey })
    let session = await keyless.driver.createSession('/repo', 'Research')
    await expect(
      keyless.driver.prompt('/repo', session.id, { agent: 'research', text: 'go' }),
    ).rejects.toThrow(/ANTHROPIC_API_KEY/)
    const { driver } = setup()
    session = await driver.createSession('/repo', 'Research')
    await expect(
      driver.prompt('/repo', session.id, { agent: 'research', text: 'go', model: 'sonnet' }),
    ).rejects.toThrow(/not a full Claude model id/)
    const unpublished = setup({ policy: async () => null })
    session = await unpublished.driver.createSession('/repo', 'Research')
    await expect(
      unpublished.driver.prompt('/repo', session.id, { agent: 'research', text: 'go' }),
    ).rejects.toThrow(/No published policy/)
  })

  it('fails the stage when the main thread ran on another model', async () => {
    const { fake, driver } = setup()
    fake.next({ model: 'other-vendor-model', usage: { 'other-vendor-model': 10 } })
    const session = await driver.createSession('/repo', 'Research')
    await expect(driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })).rejects.toThrow(
      'The stage was bound to claude-sonnet-5-5 but ran on other-vendor-model.',
    )
    expect((await driver.usage('/repo', session.id)).input).toBe(10)
  })

  it('sums usage across models, subagents included', async () => {
    const { fake, driver } = setup()
    fake.next({ usage: { 'claude-sonnet-5-5': 100, 'claude-haiku-5-5': 20 } })
    const session = await driver.createSession('/repo', 'Research')
    await driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })
    const usage = await driver.usage('/repo', session.id)
    expect(usage.input).toBe(120)
    expect(usage.reportedMessages).toBe(1)
  })

  it('interrupts a running stage on abort, and answers false when nothing runs', async () => {
    const { fake, driver } = setup()
    fake.next({ hang: true })
    const session = await driver.createSession('/repo', 'Research')
    expect(await driver.abort('/repo', session.id)).toBe(false)
    const running = driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1))
    expect(await driver.abort('/repo', session.id)).toBe(true)
    await running
    expect(fake.interrupted).toEqual([1])
  })

  it('resumes the same Claude Code session on a second prompt', async () => {
    const { fake, driver } = setup()
    const session = await driver.createSession('/repo', 'Plan')
    await driver.prompt('/repo', session.id, { agent: 'planner', text: 'one' })
    await driver.prompt('/repo', session.id, { agent: 'planner', text: 'two' })
    expect(fake.calls[1].options.resume).toBe(session.id)
    expect(fake.calls[1].options.sessionId).toBeUndefined()
  })

  it('reports files changed in a real repository through the git baseline', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ct-claude-driver-'))
    folders.push(root)
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } })
    git('init', '-q')
    writeFileSync(join(root, 'a.ts'), 'one\n')
    git('add', '-A')
    git('-c', 'user.email=t@e', '-c', 'user.name=T', 'commit', '-qm', 'base')
    const fake = new FakeClaudeSdk()
    const driver = new ClaudeCodeDriver({
      binding: (path) => claudeBinding(path),
      policy: async (path) => compilePluginPolicy(claudeBinding(path), 'http://127.0.0.1:9'),
      sdk: fake.sdk,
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
