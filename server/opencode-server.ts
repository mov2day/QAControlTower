import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import type { CommandRecord, Usage } from '../src/types.js'
import { assertSafeArguments, killTree, openCodeEnvironment } from './opencode-cli.js'
import { listenerPid, type ProcessRegistry } from './process-registry.js'

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address ? address.port : 0
      probe.close(() => resolvePort(port))
    })
  })
}

const delay = (ms: number) => new Promise((done) => setTimeout(done, ms))

export interface MessagePart {
  type: string
  text?: string
  tool?: string
  state?: {
    status?: string
    error?: string
    input?: Record<string, unknown>
    output?: string
    metadata?: Record<string, unknown>
  }
}

export interface SessionMessage {
  info: {
    id: string
    role: string
    providerID?: string
    modelID?: string
    error?: { name?: string; data?: { message?: string } }
    /** Assistant messages carry what the provider reported for that turn. */
    tokens?: {
      input?: number
      output?: number
      reasoning?: number
      cache?: { read?: number; write?: number }
    }
    cost?: number
  }
  parts: MessagePart[]
}

export interface FileDiff {
  path?: string
  file?: string
  status?: string
  patch?: string
  diff?: string
}

/** A managed `opencode serve` process scoped to one repository. */
export class OpenCodeInstance {
  /** The process actually serving the port; differs from `child` when launched via a shell. */
  serverPid: number | null = null

  private constructor(
    readonly repositoryPath: string,
    readonly baseUrl: string,
    readonly port: number,
    private readonly child: ChildProcess,
  ) {}

  static async start(repositoryPath: string): Promise<OpenCodeInstance> {
    const port = await freePort()
    const args = ['serve', '--port', String(port), '--hostname', '127.0.0.1']
    assertSafeArguments(args)
    const child = spawn('opencode', args, {
      cwd: repositoryPath,
      env: openCodeEnvironment(process.env),
      shell: true,
      windowsHide: true,
    })

    // Kept so a startup failure can report why, instead of just "not healthy".
    let log = ''
    const capture = (chunk: unknown) => {
      log = `${log}${String(chunk)}`.slice(-4000)
    }
    child.stdout?.on('data', capture)
    child.stderr?.on('data', capture)

    const baseUrl = `http://127.0.0.1:${port}`
    const instance = new OpenCodeInstance(repositoryPath, baseUrl, port, child)
    // First start in a repository can install plugin dependencies, which is slow.
    const deadline = Date.now() + 180_000
    let lastProbe = 'no probe completed'
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(
          `opencode serve exited with code ${child.exitCode}. Output:\n${log.trim() || '(none)'}`,
        )
      }
      try {
        // Bounded so one stalled request cannot consume the whole startup deadline.
        const response = await fetch(`${baseUrl}/global/health`, {
          signal: AbortSignal.timeout(5_000),
        })
        if (response.ok) {
          instance.serverPid = (await listenerPid(port)) ?? child.pid ?? null
          return instance
        }
        lastProbe = `HTTP ${response.status}`
      } catch (error) {
        const cause = (error as { cause?: { code?: string } }).cause?.code
        lastProbe = cause ?? (error instanceof Error ? error.name : String(error))
      }
      await delay(300)
    }
    instance.stop()
    throw new Error(
      `opencode serve did not become healthy at ${baseUrl} (last probe: ${lastProbe}). Output:\n${log.trim() || '(none)'}`,
    )
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    })
    if (!response.ok) {
      throw new Error(
        `OpenCode ${init?.method ?? 'GET'} ${path} failed: ${response.status} ${await response.text()}`,
      )
    }
    if (response.status === 204) return undefined as T
    return (await response.json()) as T
  }

  createSession(title: string) {
    return this.request<{ id: string }>('/session', {
      method: 'POST',
      body: JSON.stringify({ title }),
    })
  }

  /**
   * Blocking prompt: resolves with the assistant reply for this stage.
   *
   * OpenCode reports provider failures in the message body with a 200 status, so the
   * reply is inspected before it is treated as a successful stage result.
   */
  async prompt(sessionId: string, agent: string, text: string, model?: string | null) {
    const body: Record<string, unknown> = { agent, parts: [{ type: 'text', text }] }
    if (model) {
      const [providerID, ...rest] = model.split('/')
      body.model = { providerID, modelID: rest.join('/') }
    }
    const message = await this.request<SessionMessage>(`/session/${sessionId}/message`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
    const error = message.info?.error
    if (error) {
      throw new Error(`${error.name ?? 'Model error'}: ${error.data?.message ?? 'no detail supplied'}`)
    }
    return message
  }

  messages(sessionId: string) {
    return this.request<Array<{ info: SessionMessage['info']; parts: MessagePart[] }>>(
      `/session/${sessionId}/message`,
    )
  }

  /** Sessions started by `sessionId` (delegations); an older runtime without the route yields none. */
  async children(sessionId: string): Promise<Array<{ id: string }>> {
    try {
      return await this.request<Array<{ id: string }>>(`/session/${sessionId}/children`)
    } catch {
      return []
    }
  }

  abort(sessionId: string) {
    return this.request<boolean>(`/session/${sessionId}/abort`, { method: 'POST' })
  }

  /** OpenCode attaches file changes to the user message that caused them, not to the session. */
  async diff(sessionId: string): Promise<FileDiff[]> {
    const messages = await this.messages(sessionId)
    const byFile = new Map<string, FileDiff>()
    for (const message of messages) {
      if (message.info.role !== 'user') continue
      const files = await this.request<FileDiff[]>(
        `/session/${sessionId}/diff?messageID=${encodeURIComponent(message.info.id)}`,
      )
      for (const file of files) byFile.set(file.file ?? file.path ?? '', file)
    }
    return [...byFile.values()]
  }

  agents() {
    return this.request<Array<{ name: string }>>('/agent')
  }

  providers() {
    return this.request<{
      providers: Array<{ id: string; source?: string; models: Record<string, { name?: string }> }>
    }>('/config/providers')
  }

  stop() {
    killTree(this.child)
    // Covers the shell having exited already, which detaches the server from the tree.
    if (this.serverPid && this.serverPid !== this.child.pid) {
      try {
        process.kill(this.serverPid)
      } catch {
        // already gone
      }
    }
  }
}

/** Keeps one OpenCode server per repository and reuses it across runs. */
export class InstancePool {
  private readonly instances = new Map<string, Promise<OpenCodeInstance>>()

  constructor(private readonly registry?: ProcessRegistry) {}

  get(repositoryPath: string): Promise<OpenCodeInstance> {
    const existing = this.instances.get(repositoryPath)
    if (existing) return existing
    const started = OpenCodeInstance.start(repositoryPath)
      .then(async (instance) => {
        if (instance.serverPid && this.registry) {
          await this.registry.add({
            pid: instance.serverPid,
            port: instance.port,
            repositoryPath,
            startedAt: new Date().toISOString(),
          })
        }
        return instance
      })
      .catch((error) => {
        this.instances.delete(repositoryPath)
        throw error
      })
    this.instances.set(repositoryPath, started)
    return started
  }

  async release(repositoryPath: string) {
    const existing = this.instances.get(repositoryPath)
    if (!existing) return
    this.instances.delete(repositoryPath)
    try {
      const instance = await existing
      instance.stop()
      if (instance.serverPid) await this.registry?.remove(instance.serverPid)
    } catch {
      // already gone
    }
  }

  async stopAll() {
    for (const path of [...this.instances.keys()]) await this.release(path)
  }
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

/**
 * Tokens and cost as the runtime reported them for a session transcript. A message counts as reported
 * only when it carries a non-zero token figure, so a runtime that reports nothing shows as "not
 * reported" rather than as free.
 */
export function usageOf(messages: Array<{ info: SessionMessage['info'] }>): Usage {
  const usage: Usage = {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    reportedMessages: 0,
  }
  for (const { info } of messages) {
    if (info.role !== 'assistant' || !info.tokens) continue
    const input = count(info.tokens.input)
    const output = count(info.tokens.output)
    const reasoning = count(info.tokens.reasoning)
    const cacheRead = count(info.tokens.cache?.read)
    const cacheWrite = count(info.tokens.cache?.write)
    if (input + output + reasoning + cacheRead + cacheWrite === 0) continue
    usage.input += input
    usage.output += output
    usage.reasoning += reasoning
    usage.cacheRead += cacheRead
    usage.cacheWrite += cacheWrite
    usage.cost += count(info.cost)
    usage.reportedMessages += 1
  }
  return usage
}

/** A session's own usage plus the sessions it delegated to, so a Research stage that used the web-reader is whole. */
export async function sessionUsage(
  instance: Pick<OpenCodeInstance, 'messages'> & Partial<Pick<OpenCodeInstance, 'children'>>,
  sessionId: string,
  own?: Array<{ info: SessionMessage['info'] }>,
): Promise<Usage> {
  const total = usageOf(own ?? (await instance.messages(sessionId).catch(() => [])))
  const children = instance.children ? await instance.children(sessionId).catch(() => []) : []
  for (const child of children) {
    const part = usageOf(await instance.messages(child.id).catch(() => []))
    total.input += part.input
    total.output += part.output
    total.reasoning += part.reasoning
    total.cacheRead += part.cacheRead
    total.cacheWrite += part.cacheWrite
    total.cost += part.cost
    total.reportedMessages += part.reportedMessages
  }
  return total
}

export const textOf = (message: SessionMessage): string =>
  (message.parts ?? [])
    .filter((part) => part.type === 'text' && part.text)
    .map((part) => part.text as string)
    .join('\n')
    .trim()

/**
 * Failed tool calls from a session transcript.
 *
 * OpenCode enforces the compiled permission map itself and rejects a call before the
 * Control Tower plugin's hook runs, so those denials never reach the plugin callback.
 * Reading the transcript back keeps the evidence trail complete.
 */
export function failedToolCalls(
  messages: Array<{ parts: MessagePart[] }>,
): Array<{ tool: string; target: string; detail: string }> {
  const failures: Array<{ tool: string; target: string; detail: string }> = []
  for (const message of messages) {
    for (const part of message.parts ?? []) {
      if (part.state?.status !== 'error' || !part.tool) continue
      failures.push({
        tool: part.tool,
        target: targetOf(part.state.input ?? {}),
        detail: part.state.error ?? 'Tool call failed.',
      })
    }
  }
  return failures
}

/**
 * Shell commands that actually ran. OpenCode records a non-zero exit as a completed
 * call with `metadata.exit`, so the exit code, not the agent's prose, decides pass/fail.
 */
export function commandsRun(messages: Array<{ parts: MessagePart[] }>): CommandRecord[] {
  const commands: CommandRecord[] = []
  for (const message of messages) {
    for (const part of message.parts ?? []) {
      if (part.tool !== 'bash' || part.state?.status !== 'completed') continue
      const { input = {}, metadata = {}, output } = part.state
      const text = typeof metadata.output === 'string' ? metadata.output : (output ?? '')
      commands.push({
        command: typeof input.command === 'string' ? input.command : '(unknown command)',
        exit: typeof metadata.exit === 'number' ? metadata.exit : null,
        output: text.slice(-4000),
      })
    }
  }
  return commands
}

/** Tool inputs vary by tool, so fall back to a readable summary rather than blank. */
function targetOf(input: Record<string, unknown>): string {
  if (typeof input.patchText === 'string') {
    const files = [
      ...input.patchText.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm),
    ].map((match) => match[1].trim())
    if (files.length > 0) return files.join(', ').slice(0, 200)
  }
  for (const key of ['filePath', 'path', 'command', 'url', 'name', 'pattern', 'patch']) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 200)
  }
  const summary = Object.entries(input)
    .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(' ')
  return summary.slice(0, 200) || '(no input recorded)'
}
