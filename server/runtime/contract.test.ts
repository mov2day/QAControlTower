// @vitest-environment node
import { vi } from 'vitest'
import { FakeRuntimeDriver } from '../testing/fake-runtime.js'
import { runDriverContract, type ContractHarness } from './contract.js'
import { OpenCodeDriver } from './opencode.js'

/** The scripted fake, driven through the contract's vocabulary. */
function fakeHarness(): ContractHarness {
  let reply = 'finished'
  let failure: string | null = null
  let pending: Parameters<ContractHarness['leave']>[0] = {}
  const sessionEvidence = new Map<string, Parameters<ContractHarness['leave']>[0]>()
  const script = {
    reply: (agent: string) => {
      if (failure) {
        const message = failure
        failure = null
        throw new Error(message)
      }
      return reply || agent
    },
    commands: () => [],
    denied: () => [],
    changed: () => [],
    tokens: () => 0,
  }
  const driver = new FakeRuntimeDriver(script)
  const inner = driver.prompt.bind(driver)
  driver.prompt = async (repo, sessionId, request) => {
    sessionEvidence.set(sessionId, pending)
    pending = {}
    return inner(repo, sessionId, request)
  }
  const evidenceOf = (sessionId: string) => sessionEvidence.get(sessionId) ?? {}
  const collect = driver.collect.bind(driver)
  driver.collect = async (repo, sessionId) => {
    const base = await collect(repo, sessionId)
    const left = evidenceOf(sessionId)
    const usage = await driver.usage(repo, sessionId)
    return {
      ...base,
      commands: (left.commands ?? []).map((c) => ({ command: c.command, exit: c.exit, output: '' })),
      deniedCalls: (left.denied ?? []).map((d) => ({ ...d, detail: 'denied' })),
      changedFiles: left.changed ?? [],
      usage,
    }
  }
  const usage = driver.usage.bind(driver)
  driver.usage = async (repo, sessionId) => {
    const tokens = evidenceOf(sessionId).tokens ?? 0
    const base = await usage(repo, sessionId)
    return tokens > 0 ? { ...base, input: tokens, reportedMessages: 1 } : base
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
      pending = evidence
    },
  }
}

/** The OpenCode driver over a fake `opencode serve` that speaks its message format. */
function openCodeHarness(): ContractHarness {
  let reply = 'finished'
  let failure: string | null = null
  let pending: Parameters<ContractHarness['leave']>[0] = {}
  const evidence = new Map<string, Parameters<ContractHarness['leave']>[0]>()
  let counter = 0
  const instance = {
    providers: async () => ({ providers: [] }),
    createSession: async () => ({ id: `oc_${++counter}` }),
    prompt: async (sessionId: string) => {
      if (failure) {
        const message = failure
        failure = null
        throw new Error(message)
      }
      evidence.set(sessionId, pending)
      pending = {}
      return { info: { id: 'm', role: 'assistant' }, parts: [{ type: 'text', text: reply }] }
    },
    diff: async (sessionId: string) =>
      (evidence.get(sessionId)?.changed ?? []).map((c) => ({ file: c.file, patch: c.patch })),
    messages: async (sessionId: string) => {
      const left = evidence.get(sessionId) ?? {}
      return [
        {
          info: {
            id: 'a',
            role: 'assistant',
            ...(left.tokens ? { tokens: { input: left.tokens, output: 0 } } : {}),
          },
          parts: [
            ...(left.commands ?? []).map((c) => ({
              type: 'tool',
              tool: 'bash',
              state: {
                status: 'completed',
                input: { command: c.command },
                metadata: { exit: c.exit, output: '' },
              },
            })),
            ...(left.denied ?? []).map((d) => ({
              type: 'tool',
              tool: d.tool,
              state: { status: 'error', input: { filePath: d.target }, error: 'denied' },
            })),
          ],
        },
      ]
    },
    abort: async () => true,
  }
  const driver = new OpenCodeDriver({
    get: async () => instance as never,
    release: vi.fn(async () => undefined),
    stopAll: vi.fn(async () => undefined),
  })
  return {
    driver,
    reply: (text) => {
      reply = text
    },
    failNextPrompt: (message) => {
      failure = message
    },
    leave: (left) => {
      pending = left
    },
  }
}

runDriverContract('FakeRuntimeDriver', fakeHarness)
runDriverContract('OpenCodeDriver', openCodeHarness)
