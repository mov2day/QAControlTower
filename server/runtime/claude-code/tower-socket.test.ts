// @vitest-environment node
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { compilePluginPolicy } from '../../policy.js'
import { claudeBinding } from '../../testing/claude-binding.js'
import type { ExecResult, SandboxedExecutor } from '../executor.js'
import { HOOK_SCRIPT, MCP_SCRIPT } from './launch-plan.js'
import { serveTowerSocket, stageSandbox, type TowerSocket } from './tower-socket.js'
import { RUN_COMMAND_TOOL } from './tools.js'

const ROOT = '/tmp/claude-socket'
const policy = compilePluginPolicy(claudeBinding(ROOT), 'http://127.0.0.1:9')
const opened: TowerSocket[] = []
const folders: string[] = []
afterEach(async () => {
  for (const socket of opened.splice(0)) await socket.close()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/** Socket paths must stay short (104 bytes on macOS), so they live under /tmp. */
const socketPath = () => {
  const folder = mkdtempSync('/tmp/ct-test-')
  folders.push(folder)
  return join(folder, 's.sock')
}

const result = (exitCode: number): ExecResult => ({
  exitCode,
  signal: null,
  stdout: 'out',
  stderr: '',
  durationMs: 1,
  timedOut: false,
  truncated: false,
  executor: 'tower-seatbelt',
})

async function open(mainAgent: string, exit = 0) {
  const executor: SandboxedExecutor = { id: 'tower-seatbelt', run: vi.fn(async () => result(exit)) }
  const socket = await serveTowerSocket({
    path: socketPath(),
    policy,
    root: ROOT,
    mainAgent,
    command: {
      agentId: mainAgent,
      executor,
      sandbox: stageSandbox(ROOT, policy, mainAgent, '/tmp/scratch'),
      env: { PATH: '/usr/bin:/bin' },
    },
  })
  opened.push(socket)
  return { socket, executor }
}

function run(script: string, args: string[], stdin: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    child.stdin.end(stdin)
  })
}

const hook = (socket: string, input: Record<string, unknown>) =>
  run(
    HOOK_SCRIPT,
    [socket],
    JSON.stringify({ hook_event_name: 'PreToolUse', tool_use_id: 'tu_1', cwd: ROOT, ...input }),
  )

describe('the hook script and the Tower socket', () => {
  it('allows a permitted call silently', async () => {
    const { socket } = await open('implementer')
    const outcome = await hook(socket.path, {
      tool_name: 'Edit',
      tool_input: { file_path: `${ROOT}/tests/a.spec.ts` },
    })
    expect(outcome).toMatchObject({ code: 0, stdout: '' })
    expect(socket.denials).toEqual([])
  })

  it('denies a write to .env with the rule, and records it', async () => {
    const { socket } = await open('implementer')
    const outcome = await hook(socket.path, { tool_name: 'Write', tool_input: { file_path: `${ROOT}/.env` } })
    expect(outcome.code).toBe(0)
    const output = JSON.parse(outcome.stdout)
    expect(output.hookSpecificOutput.permissionDecision).toBe('deny')
    expect(output.hookSpecificOutput.permissionDecisionReason).toMatch(/rule /)
    expect(socket.denials).toEqual([
      expect.objectContaining({ toolUseId: 'tu_1', tool: 'edit', target: '.env', agentId: 'implementer' }),
    ])
  })

  it('decides a subagent call as that subagent, and refuses unknown tools and agents', async () => {
    const { socket } = await open('research')
    expect(
      (
        await hook(socket.path, {
          tool_name: 'WebFetch',
          tool_input: { url: 'https://x.dev' },
          agent_type: 'web-reader',
        })
      ).stdout,
    ).toBe('')
    for (const input of [
      { tool_name: 'WebFetch', tool_input: { url: 'https://x.dev' } },
      { tool_name: 'Monitor', tool_input: {} },
      { tool_name: 'Read', tool_input: { file_path: `${ROOT}/a` }, agent_type: 'general-purpose' },
    ]) {
      expect(JSON.parse((await hook(socket.path, input)).stdout).hookSpecificOutput.permissionDecision).toBe(
        'deny',
      )
    }
    expect(socket.denials.map((denial) => denial.ruleId)).toEqual([
      'WEB-READER-ONLY',
      'TOOL-UNKNOWN',
      'AGENT-NOT-IN-POLICY',
    ])
  })

  it('decides paths Claude Code reports through the real path of a symlinked repository', async () => {
    const folder = mkdtempSync('/tmp/ct-link-')
    folders.push(folder)
    mkdirSync(join(folder, 'real'))
    symlinkSync(join(folder, 'real'), join(folder, 'link'))
    const linked = join(folder, 'link')
    const socket = await serveTowerSocket({
      path: socketPath(),
      policy: compilePluginPolicy(claudeBinding(linked), 'http://127.0.0.1:9'),
      root: linked,
      mainAgent: 'implementer',
    })
    opened.push(socket)
    const real = realpathSync(join(folder, 'real'))
    expect(
      (await hook(socket.path, { tool_name: 'Read', tool_input: { file_path: `${real}/a.ts` } })).stdout,
    ).toBe('')
    await hook(socket.path, { tool_name: 'Write', tool_input: { file_path: `${real}/.env` } })
    expect(socket.denials.map((denial) => denial.target)).toEqual(['.env'])
  })

  it('records post-tool events, including a failing command’s text', async () => {
    const { socket } = await open('implementer')
    await run(
      HOOK_SCRIPT,
      [socket.path],
      JSON.stringify({
        hook_event_name: 'PostToolUseFailure',
        tool_name: 'Bash',
        error: 'Exit code 3\nboom',
      }),
    )
    expect(socket.events).toEqual([
      expect.objectContaining({ event: 'PostToolUseFailure', error: 'Exit code 3\nboom' }),
    ])
  })

  it('blocks (exit 2) when the Tower cannot be reached or the input is not JSON', async () => {
    expect((await hook('/tmp/ct-no-such.sock', { tool_name: 'Read', tool_input: {} })).code).toBe(2)
    const { socket } = await open('implementer')
    expect((await run(HOOK_SCRIPT, [socket.path], 'not json')).code).toBe(2)
    expect((await run(HOOK_SCRIPT, [], '{}')).code).toBe(2)
  })
})

/** Speaks to the MCP script the way Claude Code does: newline-delimited JSON-RPC over stdio. */
async function mcp(socket: string, messages: object[]) {
  const outcome = await run(
    MCP_SCRIPT,
    [socket],
    messages.map((m) => JSON.stringify({ jsonrpc: '2.0', ...m })).join('\n') + '\n',
  )
  return outcome.stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

describe('the MCP script and the Tower command runner', () => {
  it('lists one tool and runs an allowlisted command, returning the real exit code', async () => {
    const { socket, executor } = await open('executer', 3)
    const [init, list, call] = await mcp(socket.path, [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
      { id: 3, method: 'tools/call', params: { name: 'run_command', arguments: { argv: ['npm', 'test'] } } },
    ])
    expect(init.result.serverInfo.name).toBe('tower')
    expect(list.result.tools.map((tool: { name: string }) => `mcp__tower__${tool.name}`)).toEqual([
      RUN_COMMAND_TOOL,
    ])
    expect(JSON.parse(call.result.content[0].text)).toMatchObject({ command: 'npm test', exitCode: 3 })
    expect(executor.run).toHaveBeenCalledTimes(1)
    expect(socket.commands).toEqual([{ command: 'npm test', exit: 3, output: 'out' }])
  })

  it('refuses a command off the allowlist without starting it', async () => {
    const { socket, executor } = await open('executer')
    const [call] = await mcp(socket.path, [
      { id: 1, method: 'tools/call', params: { name: 'run_command', arguments: { argv: ['git', 'push'] } } },
    ])
    expect(call.result.isError).toBe(true)
    expect(executor.run).not.toHaveBeenCalled()
    expect(socket.denials).toEqual([expect.objectContaining({ tool: 'bash', target: 'git push' })])
  })

  it('has no command runner in a stage without one', async () => {
    const socket = await serveTowerSocket({
      path: socketPath(),
      policy,
      root: ROOT,
      mainAgent: 'implementer',
    })
    opened.push(socket)
    const [call] = await mcp(socket.path, [
      { id: 1, method: 'tools/call', params: { name: 'run_command', arguments: { argv: ['npm', 'test'] } } },
    ])
    expect(JSON.parse(call.result.content[0].text)).toMatchObject({ refused: true, rule: 'NO-EXECUTOR' })
  })
})

describe('stageSandbox output folders', () => {
  it('writes anywhere in the checkout until output folders are declared', () => {
    expect(stageSandbox(ROOT, policy, 'executer', '/tmp/scratch').writableRoots).toEqual([ROOT, '/tmp/scratch'])
  })
  it('limits writes to the declared folders and the scratch folder once they are', () => {
    const narrowed = { ...policy, commandOutputFolders: ['test-results', 'playwright-report'] }
    expect(stageSandbox(ROOT, narrowed, 'executer', '/tmp/scratch').writableRoots).toEqual([
      `${ROOT}/test-results`,
      `${ROOT}/playwright-report`,
      '/tmp/scratch',
    ])
  })
})
