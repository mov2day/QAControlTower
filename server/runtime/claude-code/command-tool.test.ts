// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { CommandRecord } from '../../../src/types.js'
import { compilePluginPolicy } from '../../policy.js'
import { claudeBinding } from '../../testing/claude-binding.js'
import type { ExecRequest, ExecResult, SandboxedExecutor } from '../executor.js'
import { commandTool, stageSandbox } from './command-tool.js'
import type { HookDenial } from './hooks.js'

const ROOT = '/tmp/claude-command'
const policy = compilePluginPolicy(claudeBinding(ROOT), 'http://127.0.0.1:9')

function setup(run: (request: ExecRequest) => Promise<ExecResult>) {
  const executor: SandboxedExecutor = { id: 'tower-seatbelt', run: vi.fn(run) }
  const commands: CommandRecord[] = []
  const denials: HookDenial[] = []
  const definition = commandTool({
    policy,
    agentId: 'executer',
    root: ROOT,
    executor,
    sandbox: stageSandbox(ROOT, policy, 'executer', '/tmp/scratch'),
    env: { PATH: '/usr/bin:/bin' },
    onCommand: (record) => commands.push(record),
    onDenied: (denial) => denials.push(denial),
  })
  const call = (argv: string[]) => definition.handler({ argv }, {})
  return { executor, commands, denials, call }
}

const result = (exitCode: number | null, stdout = ''): ExecResult => ({
  exitCode,
  signal: null,
  stdout,
  stderr: '',
  durationMs: 5,
  timedOut: false,
  truncated: false,
  executor: 'tower-seatbelt',
})

describe('stageSandbox', () => {
  it('denies secrets under the repository, keeps writes inside it, and turns the network off', () => {
    const sandbox = stageSandbox(ROOT, policy, 'executer', '/tmp/scratch')
    expect(sandbox.network).toBe(false)
    expect(sandbox.writableRoots).toEqual([ROOT, '/tmp/scratch'])
    expect(sandbox.deniedReads).toContain(`${ROOT}/**/.env`)
    expect(sandbox.deniedReads).toContain(`${ROOT}/.claude/control-tower/secret.json`)
    expect(sandbox.deniedReads.every((path) => path.startsWith('/'))).toBe(true)
  })
})

describe('run_command', () => {
  it('runs an allowlisted command in the executor and records its real exit code', async () => {
    const { executor, commands, call } = setup(async () => result(1, '1 failing'))
    const reply = await call(['npm', 'test'])
    expect(executor.run).toHaveBeenCalledWith(
      expect.objectContaining({ argv: ['npm', 'test'], cwd: ROOT, env: { PATH: '/usr/bin:/bin' } }),
    )
    expect(commands).toEqual([{ command: 'npm test', exit: 1, output: '1 failing' }])
    expect(reply.isError).toBeUndefined()
    expect(JSON.parse((reply.content[0] as { text: string }).text)).toMatchObject({ exitCode: 1 })
  })

  it('refuses a command off the allowlist without starting it, and records the denial', async () => {
    const { executor, commands, denials, call } = setup(async () => result(0))
    const reply = await call(['git', 'push', 'origin', 'main'])
    expect(executor.run).not.toHaveBeenCalled()
    expect(commands).toEqual([])
    expect(denials).toEqual([expect.objectContaining({ tool: 'bash', target: 'git push origin main' })])
    expect(reply.isError).toBe(true)
  })

  it('records an executor failure as an unknown exit code, never as a pass', async () => {
    const { commands, call } = setup(async () => {
      throw new Error('sandbox-exec missing')
    })
    const reply = await call(['npm', 'test'])
    expect(commands).toEqual([
      { command: 'npm test', exit: null, output: expect.stringMatching(/sandbox-exec missing/) },
    ])
    expect(reply.isError).toBe(true)
  })
})
