// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OpenCodeInstance, commandsRun, failedToolCalls, sessionUsage, textOf } from '../opencode-server.js'
import { OpenCodeDriver } from './opencode.js'

const messages = [
  { info: { id: 'u', role: 'user' }, parts: [] },
  {
    info: { id: 'a', role: 'assistant', tokens: { input: 100, output: 20 }, cost: 0.01 },
    parts: [
      { type: 'text', text: 'done' },
      {
        type: 'tool',
        tool: 'bash',
        state: { status: 'completed', input: { command: 'npm test' }, metadata: { exit: 1, output: 'boom' } },
      },
      {
        type: 'tool',
        tool: 'edit',
        state: { status: 'error', input: { filePath: 'a.ts' }, error: 'denied' },
      },
    ],
  },
]

function fakeInstance(overrides: Record<string, unknown> = {}) {
  const calls: string[] = []
  const record = <T>(name: string, value: T) => {
    calls.push(name)
    return value
  }
  const instance = {
    createSession: vi.fn(async (title: string) => record('createSession', { id: `ses_${title}` })),
    providers: vi.fn(async () => ({ providers: [] })),
    prompt: vi.fn(async () =>
      record('prompt', { info: { id: 'm', role: 'assistant' }, parts: [{ type: 'text', text: 'hello' }] }),
    ),
    diff: vi.fn(async () =>
      record('diff', [
        { path: 'src/a.ts', status: 'modified', diff: '+x' },
        { file: 'b.ts', patch: '+y' },
      ]),
    ),
    messages: vi.fn(async () => record('messages', messages)),
    children: vi.fn(async () => record('children', [])),
    abort: vi.fn(async () => record('abort', true)),
    ...overrides,
  }
  return { instance, calls }
}

const poolOf = (instance: unknown) => ({
  get: vi.fn(async () => instance as never),
  release: vi.fn(async () => undefined),
  stopAll: vi.fn(async () => undefined),
})

describe('OpenCodeDriver', () => {
  it('creates a session in the repository the pool serves and passes the title', async () => {
    const { instance } = fakeInstance()
    const pool = poolOf(instance)
    const session = await new OpenCodeDriver(pool).createSession('/repo', 'Research — run_1')
    expect(session).toEqual({ id: 'ses_Research — run_1' })
    expect(pool.get).toHaveBeenCalledWith('/repo')
  })

  it('passes agent, text and model through and returns the reply text', async () => {
    const { instance } = fakeInstance()
    const reply = await new OpenCodeDriver(poolOf(instance)).prompt('/repo', 'ses_1', {
      agent: 'research',
      text: 'go',
      model: 'prov/model',
    })
    expect(instance.prompt).toHaveBeenCalledWith('ses_1', 'research', 'go', 'prov/model')
    expect(reply).toEqual({ text: 'hello' })
  })

  it.each(['api', 'env'])(
    'refuses a selected provider reported as %s before sending a prompt',
    async (source) => {
      const { instance } = fakeInstance({
        providers: vi.fn(async () => ({
          providers: [{ id: 'openai', source, models: {}, key: 'FAKE_SECRET_DO_NOT_LOG' }],
        })),
      })
      const driver = new OpenCodeDriver(poolOf(instance))
      await expect(
        driver.prompt('/repo', 's', { agent: 'research', text: 'go', model: 'openai/test' }),
      ).rejects.toThrow(/requires subscription authentication/)
      expect(instance.prompt).not.toHaveBeenCalled()
    },
  )

  it('does not block a selected provider on an unrelated saved API credential', async () => {
    const { instance } = fakeInstance({
      providers: vi.fn(async () => ({
        providers: [
          { id: 'other', source: 'api', models: {} },
          { id: 'openai', source: 'custom', models: {} },
        ],
      })),
    })
    const driver = new OpenCodeDriver(poolOf(instance))
    expect(
      await driver.prompt('/repo', 's', { agent: 'research', text: 'go', model: 'openai/test' }),
    ).toEqual({ text: 'hello' })
  })

  it('does not send a prompt when the provider source cannot be checked', async () => {
    const { instance } = fakeInstance({
      providers: vi.fn(async () => {
        throw new Error('provider lookup failed')
      }),
    })
    await expect(
      new OpenCodeDriver(poolOf(instance)).prompt('/repo', 's', {
        agent: 'research',
        text: 'go',
        model: 'openai/test',
      }),
    ).rejects.toThrow('no model request was sent')
    expect(instance.prompt).not.toHaveBeenCalled()
  })

  it('reports a model only when the assistant response identifies both provider and model', async () => {
    const { instance } = fakeInstance({
      prompt: vi.fn(async () => ({
        info: { id: 'm', role: 'assistant', providerID: 'actual', modelID: 'model/name' },
        parts: [{ type: 'text', text: 'hello' }],
      })),
    })
    const driver = new OpenCodeDriver(poolOf(instance))
    expect(
      await driver.prompt('/repo', 's', { agent: 'research', text: 'go', model: 'requested/model' }),
    ).toEqual({
      text: 'hello',
      observedModel: 'actual/model/name',
    })
  })

  it('throws when OpenCode reports a provider failure inside a 200 reply', async () => {
    const instance = Object.create(OpenCodeInstance.prototype) as OpenCodeInstance
    Object.assign(instance, { baseUrl: 'http://127.0.0.1:1' })
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              info: {
                id: 'm',
                role: 'assistant',
                error: { name: 'ProviderError', data: { message: 'quota' } },
              },
              parts: [],
            }),
            { status: 200 },
          ),
      ),
    )
    await expect(
      new OpenCodeDriver(poolOf(instance)).prompt('/repo', 'ses_1', { agent: 'research', text: 'go' }),
    ).rejects.toThrow(/ProviderError: quota/)
  })

  it('collects the same evidence the orchestrator used to derive itself, in the same order', async () => {
    const { instance, calls } = fakeInstance()
    const evidence = await new OpenCodeDriver(poolOf(instance)).collect('/repo', 'ses_1')
    expect(evidence.changedFiles).toEqual([
      { file: 'src/a.ts', status: 'modified', patch: '+x' },
      { file: 'b.ts', status: undefined, patch: '+y' },
    ])
    expect(evidence.commands).toEqual(commandsRun(messages))
    expect(evidence.deniedCalls).toEqual(failedToolCalls(messages))
    expect(evidence.usage).toEqual(await sessionUsage(instance as never, 'ses_1', messages))
    expect(calls.slice(0, 3)).toEqual(['diff', 'messages', 'children'])
  })

  it('returns empty lists, not an error, when diff or messages fail', async () => {
    const { instance } = fakeInstance({
      diff: vi.fn(async () => {
        throw new Error('no diff')
      }),
      messages: vi.fn(async () => {
        throw new Error('gone')
      }),
    })
    const evidence = await new OpenCodeDriver(poolOf(instance)).collect('/repo', 'ses_1')
    expect(evidence).toMatchObject({ changedFiles: [], commands: [], deniedCalls: [] })
    expect(evidence.usage.reportedMessages).toBe(0)
  })

  it('reads usage without asking for a diff', async () => {
    const { instance } = fakeInstance()
    const usage = await new OpenCodeDriver(poolOf(instance)).usage('/repo', 'ses_1')
    expect(instance.diff).not.toHaveBeenCalled()
    expect(instance.messages).toHaveBeenCalled()
    expect(usage.input).toBe(100)
  })

  it('aborts in the right repository, and releases and stops through the pool', async () => {
    const { instance } = fakeInstance()
    const pool = poolOf(instance)
    const driver = new OpenCodeDriver(pool)
    await expect(driver.abort('/repo', 'ses_1')).resolves.toBe(true)
    expect(pool.get).toHaveBeenCalledWith('/repo')
    await driver.release('/repo')
    await driver.stopAll()
    expect(pool.release).toHaveBeenCalledWith('/repo')
    expect(pool.stopAll).toHaveBeenCalledTimes(1)
    expect(textOf({ info: { id: 'x', role: 'assistant' }, parts: [] })).toBe('')
  })
})

afterEach(() => vi.unstubAllGlobals())
