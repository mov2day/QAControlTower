// @vitest-environment node
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Binding } from '../../../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE } from '../../catalog.js'
import { FLOOR, type PluginAgentRules, type PluginPolicy } from '../../policy.js'
import { FakeCodexServer } from '../../testing/fake-codex-app-server.js'
import { runDriverContract, type ContractHarness } from '../contract.js'
import type { ExecResult, SandboxedExecutor } from '../executor.js'
import type { CodexSignIn } from './driver-home.js'
import { profileId } from './driver-profile.js'
import {
  APPROVALS,
  commandArgv,
  createCodexDriver,
  MAX_DECLINE_EXPLANATIONS,
  RUN_COMMAND_TOOL,
} from './driver.js'

const IMPLEMENTER = profileId('implementer', '/repo')

const rules = (overrides: Partial<PluginAgentRules>): PluginAgentRules => ({
  ...FLOOR,
  read: { default: 'allow', allow: [], deny: ['**/.env'] },
  ...overrides,
})

const testBinding = {
  id: 'bnd_test',
  repositoryName: 'demo',
  repositoryPath: '/repo',
  runtime: 'codex',
  status: 'published',
  policyVersion: 1,
  defaultModel: 'openai/gpt-5.4',
  agents: cloneBuiltInAgents(),
  pipeline: structuredClone(DEFAULT_PIPELINE),
  budgets: { maxRunMinutes: 10, maxRepairAttempts: 2, maxReviewRounds: 2 },
  reviewPolicy: { assertionChanges: true, sensitivePaths: [] },
  revokedSkills: [],
  createdAt: '',
  updatedAt: '',
  publishedAt: null,
  revocation: null,
  lastDeployment: null,
} as unknown as Binding

const policy = {
  bindingId: 'b',
  policyVersion: 1,
  compilerVersion: 1,
  revoked: false,
  revokedSkills: [],
  repositoryPath: '/repo',
  towerUrl: 'http://tower',
  mcpWriteTools: [],
  pipeline: {},
  floor: FLOOR,
  agents: {
    research: rules({}),
    reviewer: rules({}),
    implementer: rules({ edit: { default: 'deny', allow: ['src/**'], deny: [] } }),
    executer: rules({ bash: { default: 'deny', allow: ['npm test', 'npm run lint'], deny: [] } }),
  },
} as unknown as PluginPolicy

type Left = Parameters<ContractHarness['leave']>[0]

/** Spy executor: exit codes by command line, and a record of every run. */
function spyExecutor(exits: Map<string, number>) {
  const runs: string[][] = []
  const executor: SandboxedExecutor = {
    id: 'codex-command-exec',
    run: vi.fn(async (request): Promise<ExecResult> => {
      runs.push(request.argv)
      return {
        exitCode: exits.get(request.argv.join(' ')) ?? 0,
        signal: null,
        stdout: 'ran\n',
        stderr: '',
        durationMs: 1,
        timedOut: false,
        truncated: false,
        executor: 'codex-command-exec',
      }
    }),
  }
  return { executor, runs }
}

/**
 * A fake app-server that plays a turn: announces and requests approval for edits, calls the Tower tool for
 * commands when the thread has it, reports usage, replies, completes. Everything it is asked is recorded.
 */
function scriptedServer() {
  const server = new FakeCodexServer()
  let threads = 0
  let turns = 0
  const tools = new Map<string, boolean>()
  const state = {
    reply: 'finished',
    failure: null as string | null,
    pending: {} as Left,
    shell: [] as { command: string; exit: number | null; status?: 'completed' | 'failed' | 'declined' }[],
    mcp: [] as { server: string; tool: string; status: 'completed' | 'failed' }[],
    approvals: [] as { method: string; decision: unknown }[],
  }
  server.on('thread/start', (params) => {
    const id = `thr_${++threads}`
    tools.set(id, Boolean(params.dynamicTools?.length))
    return { thread: { id }, model: params.model ?? 'gpt-test' }
  })
  server.on('turn/interrupt', () => ({}))
  server.on('turn/start', (params) => {
    const turnId = `turn_${++turns}`
    const threadId = params.threadId
    const cwd = params.cwd
    const left = state.pending
    state.pending = {}
    const failure = state.failure
    state.failure = null
    const reply = state.reply
    setTimeout(async () => {
      const done = (status: string, error: string | null = null) =>
        server.notify('turn/completed', {
          threadId,
          turn: { id: turnId, items: [], status, error: error ? { message: error } : null },
        })
      if (failure) return done('failed', failure)
      let n = 0
      for (const denied of left.denied ?? []) {
        const id = `fc_${++n}`
        const change = { path: join(cwd, denied.target), kind: { type: 'add' }, diff: '+secret' }
        server.notify('item/started', {
          threadId,
          turnId,
          item: { type: 'fileChange', id, changes: [change] },
        })
        const answer = await server.request('item/fileChange/requestApproval', {
          threadId,
          turnId,
          itemId: id,
        })
        state.approvals.push({ method: 'fileChange', decision: answer.decision })
        server.notify('item/completed', {
          threadId,
          turnId,
          item: {
            type: 'fileChange',
            id,
            changes: [change],
            status: answer.decision === 'accept' ? 'completed' : 'declined',
          },
        })
      }
      for (const command of left.commands ?? []) {
        if (tools.get(threadId)) {
          await server.request('item/tool/call', {
            threadId,
            turnId,
            callId: `call_${++n}`,
            namespace: null,
            tool: RUN_COMMAND_TOOL,
            arguments: { command: command.command },
          })
        } else {
          server.notify('item/completed', {
            threadId,
            turnId,
            item: {
              type: 'commandExecution',
              id: `c_${++n}`,
              command: command.command,
              status: 'completed',
              exitCode: command.exit,
              aggregatedOutput: '',
            },
          })
        }
      }
      for (const command of state.shell) {
        const id = `sh_${++n}`
        server.notify('item/started', {
          threadId,
          turnId,
          item: { type: 'commandExecution', id, command: command.command, status: 'inProgress' },
        })
        server.notify('item/completed', {
          threadId,
          turnId,
          item: {
            type: 'commandExecution',
            id,
            command: command.command,
            status: command.status ?? 'completed',
            exitCode: command.exit,
            aggregatedOutput: '',
          },
        })
      }
      for (const changed of left.changed ?? []) {
        server.notify('item/completed', {
          threadId,
          turnId,
          item: {
            type: 'fileChange',
            id: `fc_${++n}`,
            changes: [
              {
                path: join(cwd, changed.file),
                kind: { type: 'update', move_path: null },
                diff: changed.patch,
              },
            ],
            status: 'completed',
          },
        })
      }
      for (const call of state.mcp) {
        const item = {
          type: 'mcpToolCall',
          id: `mcp_${++n}`,
          server: call.server,
          tool: call.tool,
          arguments: { secret: 'DO_NOT_CAPTURE' },
          result: { content: 'DO_NOT_CAPTURE' },
        }
        server.notify('item/started', { threadId, turnId, item: { ...item, status: 'inProgress' } })
        server.notify('item/completed', { threadId, turnId, item: { ...item, status: call.status } })
      }
      if (left.tokens) {
        const total = {
          totalTokens: left.tokens,
          inputTokens: left.tokens,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 0,
          reasoningOutputTokens: 0,
        }
        server.notify('thread/tokenUsage/updated', {
          threadId,
          turnId,
          tokenUsage: { total, last: total, modelContextWindow: null },
        })
      }
      server.notify('item/completed', {
        threadId,
        turnId,
        item: { type: 'agentMessage', id: `m_${++n}`, text: reply, phase: null },
      })
      done('completed')
    }, 0)
    return { turn: { id: turnId, items: [], status: 'inProgress', error: null } }
  })
  return { server, state }
}

const signedIn = (): CodexSignIn => ({ signedIn: true, message: null, command: 'codex login' })

function harness(signIn: (home: string) => CodexSignIn = signedIn) {
  const { server, state } = scriptedServer()
  const exits = new Map<string, number>()
  const spy = spyExecutor(exits)
  const home = mkdtempSync(join(tmpdir(), 'ct-codex-driver-test-'))
  const driver = createCodexDriver({
    policyFor: async () => policy,
    binding: () => testBinding,
    codexHome: home,
    signIn,
    connect: () => server.transport,
    executor: spy.executor,
    version: '0.165.0',
  })
  const contract: ContractHarness = {
    driver,
    reply: (text) => {
      state.reply = text
    },
    failNextPrompt: (message) => {
      state.failure = message
    },
    leave: (left) => {
      for (const command of left.commands ?? []) exits.set(command.command, command.exit)
      state.pending = left
    },
  }
  return { contract, driver, server, state, spy, home }
}

runDriverContract('CodexDriver', () => harness().contract)

describe('CodexDriver', () => {
  it('correlates shell start with completion or refusal without claiming a declined command ran', async () => {
    const { driver, state } = harness()
    state.shell = [
      { command: 'cat README.md', exit: 0 },
      { command: 'curl example.com', exit: null, status: 'declined' },
    ]
    const session = await driver.createSession('/repo', 'Research')
    const onToolEvent = vi.fn()
    await driver.prompt('/repo', session.id, { agent: 'research', text: 'go', onToolEvent })
    const events = onToolEvent.mock.calls.map(([event]) => event)
    expect(events.map((event) => event.status)).toEqual(['started', 'completed', 'started', 'denied'])
    expect(events[0].callId).toBe(events[1].callId)
    expect(events[2].callId).toBe(events[3].callId)
    expect(events[3]).toMatchObject({ exitCode: null, exitSource: 'unknown', enforcement: 'unknown' })
    expect((await driver.collect('/repo', session.id)).commands.map((command) => command.command)).toEqual([
      'cat README.md',
    ])
  })

  it('reports MCP starts and outcomes without capturing arguments or implying a policy decision', async () => {
    const { driver, state } = harness()
    state.mcp = [
      { server: 'docs', tool: 'search', status: 'completed' },
      { server: 'docs', tool: 'fetch', status: 'failed' },
    ]
    const session = await driver.createSession('/repo', 'Research')
    const onToolEvent = vi.fn()
    await driver.prompt('/repo', session.id, { agent: 'research', text: 'go', onToolEvent })
    expect(
      onToolEvent.mock.calls.map(([event]) => [event.tool, event.target, event.status, event.enforcement]),
    ).toEqual([
      ['mcp', 'docs/search', 'started', 'unknown'],
      ['mcp', 'docs/search', 'completed', 'unknown'],
      ['mcp', 'docs/fetch', 'started', 'unknown'],
      ['mcp', 'docs/fetch', 'failed', 'unknown'],
    ])
    expect(onToolEvent.mock.calls[0][0].callId).toBe(onToolEvent.mock.calls[1][0].callId)
    expect(onToolEvent.mock.calls[2][0].callId).toBe(onToolEvent.mock.calls[3][0].callId)
    expect(JSON.stringify(onToolEvent.mock.calls)).not.toContain('DO_NOT_CAPTURE')
  })

  it('streams observed command and completed edit activity before the turn finishes, without treating denials as edits', async () => {
    const { driver, contract } = harness()
    const session = await driver.createSession('/repo', 'Implement')
    contract.leave({
      commands: [{ command: 'npm test', exit: 0 }],
      changed: [{ file: 'src/a.ts', patch: '+ok' }],
      denied: [{ tool: 'edit', target: '.env' }],
    })
    const events: string[] = []
    let finished = false
    await driver.prompt('/repo', session.id, {
      agent: 'implementer',
      text: 'go',
      onToolEvent: (event) => {
        expect(finished).toBe(false)
        events.push(`${event.tool}:${event.target}:${event.status}`)
      },
    })
    finished = true
    expect(events).toContain('bash:npm test:completed')
    expect(events).toContain('edit:src/a.ts:completed')
    expect(events.some((event) => event.includes('.env'))).toBe(false)
    expect((await driver.collect('/repo', session.id)).commands[0]).toMatchObject({
      exitSource: 'runtime',
      enforcement: 'runtime-sandbox',
    })
  })

  it('streams the Tower executor result for an allowed Execute command', async () => {
    const { driver, contract } = harness()
    const session = await driver.createSession('/repo', 'Execute')
    contract.leave({ commands: [{ command: 'npm test', exit: 0 }] })
    const onToolEvent = vi.fn()
    await driver.prompt('/repo', session.id, { agent: 'executer', text: 'go', onToolEvent })
    expect(onToolEvent).toHaveBeenCalledWith({
      tool: 'bash',
      target: 'npm test',
      status: 'completed',
      exitCode: 0,
      exitSource: 'tower-executor',
      enforcement: 'tower-executor',
    })
    expect((await driver.collect('/repo', session.id)).commands[0]).toMatchObject({
      exitSource: 'tower-executor',
      enforcement: 'tower-executor',
    })
  })

  it('passes the stage profile and granular approvals on every thread and turn', async () => {
    const { driver, server } = harness()
    const session = await driver.createSession('/repo', 'Implement')
    await driver.prompt('/repo', session.id, { agent: 'implementer', text: 'one' })
    await driver.prompt('/repo', session.id, { agent: 'implementer', text: 'two', model: 'openai/gpt-x' })
    expect(server.calls('thread/start')).toHaveLength(1)
    expect(server.calls('thread/start')[0]).toMatchObject({
      permissions: IMPLEMENTER,
      approvalPolicy: APPROVALS,
    })
    expect(server.calls('thread/start')[0].dynamicTools).toBeUndefined()
    for (const turn of server.calls('turn/start')) {
      expect(turn).toMatchObject({ permissions: IMPLEMENTER, approvalPolicy: APPROVALS, cwd: '/repo' })
    }
    expect(server.calls('turn/start')[1].model).toBe('gpt-x')
  })

  it("writes one profile per agent into the Tower's Codex home, read-only with the secrets denied", async () => {
    const { driver, home } = harness()
    await driver.prompt('/repo', (await driver.createSession('/repo', 'R')).id, {
      agent: 'research',
      text: 'go',
    })
    const config = readFileSync(join(home, 'config.toml'), 'utf8')
    for (const agent of ['research', 'reviewer', 'implementer', 'executer']) {
      expect(config).toContain(`[permissions.${profileId(agent, '/repo')}]`)
    }
    expect(config).toContain('"/repo/**/.env" = "deny"')
    expect(config).not.toMatch(/= "write"/)
  })

  it('accepts an edit the policy allows and declines and records one it does not', async () => {
    const { driver, contract, state } = harness()
    const session = await driver.createSession('/repo', 'Implement')
    contract.leave({
      denied: [
        { tool: 'edit', target: 'src/a.ts' },
        { tool: 'edit', target: 'docs/x.md' },
      ],
    })
    await driver.prompt('/repo', session.id, { agent: 'implementer', text: 'go' })
    expect(state.approvals.map((a) => a.decision)).toEqual(['accept', 'decline'])
    const evidence = await driver.collect('/repo', session.id)
    expect(evidence.deniedCalls.map((d) => [d.tool, d.target])).toEqual([['edit', 'docs/x.md']])
    expect(evidence.changedFiles.map((f) => f.file)).toEqual(['src/a.ts'])
  })

  /** A turn that proposes one patch per entry, each touching the given paths, then completes. */
  const patchTurns = (server: ReturnType<typeof harness>['server'], patches: string[][], moveTo?: string, grantRoot?: string) => {
    const decisions: unknown[] = []
    server.on('turn/steer', (params) => ({ turnId: params.expectedTurnId }))
    server.on('turn/start', (params) => {
      const turnId = 'turn_patch'
      setTimeout(async () => {
        let n = 0
        for (const paths of patches) {
          const id = `fc_${++n}`
          const changes = paths.map((path) => ({
            path: join(params.cwd, path),
            kind: { type: 'update', move_path: moveTo ?? null },
            diff: '+x',
          }))
          server.notify('item/started', {
            threadId: params.threadId,
            turnId,
            item: { type: 'fileChange', id, changes },
          })
          const answer = await server.request('item/fileChange/requestApproval', {
            threadId: params.threadId,
            turnId,
            itemId: id,
            grantRoot,
          })
          decisions.push(answer.decision)
        }
        // Give the driver's explanation time to arrive before the turn ends.
        await new Promise((resolve) => setTimeout(resolve, 20))
        server.notify('turn/completed', {
          threadId: params.threadId,
          turn: { id: turnId, items: [], status: 'completed', error: null },
        })
      }, 0)
      return { turn: { id: turnId, items: [], status: 'inProgress', error: null } }
    })
    return decisions
  }

  it.each([
    ['docs/locked.ts', undefined, 'decline'],
    ['src/renamed.ts', undefined, 'accept'],
    [undefined, '/repo', 'decline'],
  ] as const)('checks move destination %s and directory grant %s', async (moveTo, grantRoot, expected) => {
    const { driver, server } = harness()
    const decisions = patchTurns(server, [['src/a.ts']], moveTo, grantRoot)
    const session = await driver.createSession('/repo', 'Implement')
    await driver.prompt('/repo', session.id, { agent: 'implementer', text: 'go' })
    expect(decisions).toEqual([expected])
  })

  it('tells the turn which part of a declined mixed patch it may send again', async () => {
    const { driver, server } = harness()
    const decisions = patchTurns(server, [['src/a.ts', '.env.local']])
    const session = await driver.createSession('/repo', 'Implement')
    await driver.prompt('/repo', session.id, { agent: 'implementer', text: 'go' })
    expect(decisions).toEqual(['decline'])
    const evidence = await driver.collect('/repo', session.id)
    expect(evidence.deniedCalls.map((d) => d.target)).toEqual(['.env.local'])
    expect(evidence.changedFiles).toEqual([])
    const steers = server.calls('turn/steer')
    expect(steers).toHaveLength(1)
    expect(steers[0].expectedTurnId).toBe('turn_patch')
    const text = steers[0].input[0].text as string
    expect(text).toMatch(/declined your last patch as a whole/)
    expect(text).toMatch(/Refused: \.env\.local \(DEFAULT-DENY/)
    expect(text).toMatch(/allowed: src\/a\.ts\. Apply those changes again in a separate patch/)
  })

  it('says nothing was allowed when every path in the patch was refused', async () => {
    const { driver, server } = harness()
    patchTurns(server, [['.env']])
    const session = await driver.createSession('/repo', 'Implement')
    await driver.prompt('/repo', session.id, { agent: 'implementer', text: 'go' })
    expect(server.calls('turn/steer')[0].input[0].text).toMatch(/Nothing in it was allowed/)
  })

  it('explains declined patches only a few times per session, so a model cannot loop on it', async () => {
    const { driver, server } = harness()
    const patches = Array.from({ length: MAX_DECLINE_EXPLANATIONS + 2 }, () => ['src/a.ts', '.env'])
    const decisions = patchTurns(server, patches)
    const session = await driver.createSession('/repo', 'Implement')
    await driver.prompt('/repo', session.id, { agent: 'implementer', text: 'go' })
    expect(decisions.every((decision) => decision === 'decline')).toBe(true)
    expect(server.calls('turn/steer')).toHaveLength(MAX_DECLINE_EXPLANATIONS)
    expect((await driver.collect('/repo', session.id)).deniedCalls).toHaveLength(patches.length)
  })

  it('accepts an allowed patch without explaining anything', async () => {
    const { driver, server } = harness()
    const decisions = patchTurns(server, [['src/a.ts', 'src/b.ts']])
    const session = await driver.createSession('/repo', 'Implement')
    await driver.prompt('/repo', session.id, { agent: 'implementer', text: 'go' })
    expect(decisions).toEqual(['accept'])
    expect(server.calls('turn/steer')).toEqual([])
  })

  it('declines every request to run a command outside the sandbox, even an allowlisted one', async () => {
    const { driver, server } = harness()
    const session = await driver.createSession('/repo', 'Execute')
    await driver.prompt('/repo', session.id, { agent: 'executer', text: 'go' })
    const answer = await server.request('item/commandExecution/requestApproval', {
      threadId: 'thr_1',
      turnId: 't',
      itemId: 'i',
      command: 'npm test',
      reason: 'command failed; retry without sandbox?',
    })
    expect(answer).toEqual({ decision: 'decline' })
    const [denial] = (await driver.collect('/repo', session.id)).deniedCalls
    expect(denial.detail).toMatch(/^SANDBOX-ESCALATION/)
    expect(denial.detail).toContain('Allowlist alone: allowed')
  })

  it("gives Execute the Tower tool and ignores the model's own shell for its commands", async () => {
    const { driver, contract, server, state, spy } = harness()
    const session = await driver.createSession('/repo', 'Execute')
    state.shell = [{ command: '/bin/zsh -lc "echo pretend tests passed"', exit: 0 }]
    contract.leave({ commands: [{ command: 'npm test', exit: 1 }] })
    await driver.prompt('/repo', session.id, { agent: 'executer', text: 'go' })
    expect(server.calls('thread/start')[0].dynamicTools[0].name).toBe(RUN_COMMAND_TOOL)
    expect(spy.runs).toEqual([['npm', 'test']])
    expect((await driver.collect('/repo', session.id)).commands.map((c) => [c.command, c.exit])).toEqual([
      ['npm test', 1],
    ])
  })

  it('never runs a command the allowlist refuses, or one with shell operators', async () => {
    const { driver, contract, spy } = harness()
    const session = await driver.createSession('/repo', 'Execute')
    contract.leave({
      commands: [
        { command: 'git push', exit: 0 },
        { command: 'npm test && rm -rf .', exit: 0 },
      ],
    })
    await driver.prompt('/repo', session.id, { agent: 'executer', text: 'go' })
    expect(spy.runs).toEqual([])
    const evidence = await driver.collect('/repo', session.id)
    expect(evidence.commands).toEqual([])
    expect(evidence.deniedCalls.map((d) => d.target)).toEqual(['git push', 'npm test && rm -rf .'])
  })

  it('answers the Tower tool only in Execute threads', async () => {
    const { driver, server, spy } = harness()
    const session = await driver.createSession('/repo', 'Research')
    await driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })
    const answer = await server.request('item/tool/call', {
      threadId: 'thr_1',
      turnId: 't',
      callId: 'c',
      namespace: null,
      tool: RUN_COMMAND_TOOL,
      arguments: { command: 'npm test' },
    })
    expect(answer.success).toBe(false)
    expect(spy.runs).toEqual([])
  })

  it("keeps every repository's profiles in the one Tower Codex home", async () => {
    const { driver, home } = harness()
    await driver.prompt('/a', (await driver.createSession('/a', 'R')).id, { agent: 'research', text: 'go' })
    await driver.prompt('/b', (await driver.createSession('/b', 'R')).id, { agent: 'research', text: 'go' })
    const config = readFileSync(join(home, 'config.toml'), 'utf8')
    expect(config).toContain(`[permissions.${profileId('research', '/a')}]`)
    expect(config).toContain(`[permissions.${profileId('research', '/b')}]`)
    expect(profileId('research', '/a')).not.toBe(profileId('research', '/b'))
  })

  it('runs nothing until the Tower Codex home is signed in, and says what to run', async () => {
    const { driver, server } = harness((home) => ({
      signedIn: false,
      message: `Not signed in to Codex for the Tower. Run: CODEX_HOME='${home}' codex login`,
      command: `CODEX_HOME='${home}' codex login`,
    }))
    const session = await driver.createSession('/repo', 'Research')
    await expect(driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })).rejects.toThrow(
      /Not signed in to Codex for the Tower\. Run: CODEX_HOME='.+' codex login/,
    )
    expect(server.received).toEqual([])
  })

  it('refuses an agent the policy does not name before talking to Codex', async () => {
    const { driver, server } = harness()
    const session = await driver.createSession('/repo', 'X')
    await expect(driver.prompt('/repo', session.id, { agent: 'stranger', text: 'go' })).rejects.toThrow(
      /not part of this repository's policy/,
    )
    expect(server.calls('thread/start')).toEqual([])
  })

  it('records a launch context per thread and interrupts the running turn on abort', async () => {
    const { driver, server } = harness()
    const session = await driver.createSession('/repo', 'Research')
    expect(driver.launchFor(session.id)).toBeNull()
    server.on('turn/start', () => ({
      turn: { id: 'turn_hang', items: [], status: 'inProgress', error: null },
    }))
    const running = driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(driver.launchFor(session.id)).toMatchObject({
      runtime: 'codex',
      launchPath: 'tower',
      version: '0.165.0',
    })
    expect(await driver.abort('/repo', session.id)).toBe(true)
    expect(server.calls('turn/interrupt')).toEqual([{ threadId: 'thr_1', turnId: 'turn_hang' }])
    server.notify('turn/completed', {
      threadId: 'thr_1',
      turn: { id: 'turn_hang', items: [], status: 'interrupted', error: null },
    })
    await expect(running).rejects.toThrow(/interrupted/)
  })

  it('fails a running prompt when the app-server exits', async () => {
    const { driver, server } = harness()
    const session = await driver.createSession('/repo', 'Research')
    server.on('turn/start', () => ({ turn: { id: 'turn_x', items: [], status: 'inProgress', error: null } }))
    const running = driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    server.close('codex app-server exited (1)')
    await expect(running).rejects.toThrow(/exited/)
  })

  it('reports usage with cached input apart', async () => {
    const { driver, server } = harness()
    const session = await driver.createSession('/repo', 'Research')
    await driver.prompt('/repo', session.id, { agent: 'research', text: 'go' })
    const total = {
      totalTokens: 1100,
      inputTokens: 1000,
      cachedInputTokens: 800,
      cacheWriteInputTokens: 5,
      outputTokens: 100,
      reasoningOutputTokens: 20,
    }
    server.notify('thread/tokenUsage/updated', {
      threadId: 'thr_1',
      turnId: 't',
      tokenUsage: { total, last: total, modelContextWindow: null },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(await driver.usage('/repo', session.id)).toEqual({
      input: 200,
      cacheRead: 800,
      cacheWrite: 5,
      output: 100,
      reasoning: 20,
      cost: 0,
      reportedMessages: 1,
    })
  })
})

describe('command lines for the Tower tool', () => {
  it.each([
    ['npm test', ['npm', 'test']],
    ['npm run "unit tests"', ['npm', 'run', 'unit tests']],
    ['npm test; rm -rf /', null],
    ['echo $HOME', null],
    ['', null],
  ])('%s', (line, argv) => {
    expect(commandArgv(line)).toEqual(argv)
  })
})

describe('editInstructions', () => {
  it('tells a stage that may edit to use apply_patch and where, and explains the refusal to one that may not', async () => {
    const { editInstructions } = await import('./driver.js')
    expect(editInstructions({ default: 'deny', allow: ['src/**', 'tests/**'] })).toMatch(
      /read-only on purpose.*apply_patch.*src\/\*\*, tests\/\*\*/,
    )
    const denied = editInstructions({ default: 'deny', allow: [] })
    expect(denied).toMatch(/allows no file edits/)
    expect(denied).not.toMatch(/apply_patch/)
    expect(editInstructions(undefined)).toMatch(/allows no file edits/)
  })

  it('names the whole repository for default allow, whatever the allow list holds, and lets the stage read', async () => {
    const { editInstructions } = await import('./driver.js')
    const text = editInstructions({ default: 'allow', allow: ['tests/generated/**'] })!
    expect(text).toMatch(/any path not denied to you/)
    expect(text).not.toMatch(/tests\/generated/)
    expect(text).toMatch(/Reading and searching files with the sandboxed shell is allowed/)
  })
})
