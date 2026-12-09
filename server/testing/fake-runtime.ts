import type { CommandRecord, Usage } from '../../src/types.js'
import type {
  ChangedFile,
  DeniedCall,
  PromptRequest,
  RuntimeDriver,
  RuntimeSession,
  SessionEvidence,
  TurnResult,
} from '../runtime/types.js'

/** Scripted behaviour for a stand-in runtime. Each hook receives the agent and its 1-based call number. */
export interface FakeScript {
  /** Reply text; throw to simulate a provider failure. */
  reply?(agent: string, text: string, call: number): string
  commands?(agent: string, call: number): CommandRecord[]
  denied?(agent: string, call: number): DeniedCall[]
  changed?(agent: string, call: number): ChangedFile[]
  /** Input tokens the runtime reports for the session; 0 or absent means it reported none. */
  tokens?(agent: string, call: number): number
}

const noUsage = (): Usage => ({
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
  reportedMessages: 0,
})

/** A runtime driver with no process and no model, for tests of everything that sits above a runtime. */
export class FakeRuntimeDriver implements RuntimeDriver {
  readonly prompts: { repositoryPath: string; sessionId: string; agent: string; text: string }[] = []
  readonly aborts: { repositoryPath: string; sessionId: string }[] = []
  readonly released: string[] = []
  stopped = 0
  abortResult = true
  private counter = 0
  private readonly calls = new Map<string, number>()
  private readonly sessions = new Map<string, { agent: string; call: number }>()

  constructor(private readonly script: FakeScript = {}) {}

  async createSession(_repositoryPath: string, title: string): Promise<RuntimeSession> {
    this.counter += 1
    return { id: `fake_${this.counter}_${title.length}` }
  }

  async prompt(repositoryPath: string, sessionId: string, request: PromptRequest): Promise<TurnResult> {
    const call = (this.calls.get(request.agent) ?? 0) + 1
    this.calls.set(request.agent, call)
    this.sessions.set(sessionId, { agent: request.agent, call })
    this.prompts.push({ repositoryPath, sessionId, agent: request.agent, text: request.text })
    return { text: this.script.reply?.(request.agent, request.text, call) ?? `${request.agent} finished` }
  }

  async collect(_repositoryPath: string, sessionId: string): Promise<SessionEvidence> {
    const owner = this.sessions.get(sessionId)
    if (!owner) return { changedFiles: [], commands: [], deniedCalls: [], usage: noUsage() }
    return {
      changedFiles: this.script.changed?.(owner.agent, owner.call) ?? [],
      commands: this.script.commands?.(owner.agent, owner.call) ?? [],
      deniedCalls: this.script.denied?.(owner.agent, owner.call) ?? [],
      usage: await this.usage(_repositoryPath, sessionId),
    }
  }

  async usage(_repositoryPath: string, sessionId: string): Promise<Usage> {
    const owner = this.sessions.get(sessionId)
    const tokens = owner ? (this.script.tokens?.(owner.agent, owner.call) ?? 0) : 0
    return tokens > 0 ? { ...noUsage(), input: tokens, cost: tokens / 1e6, reportedMessages: 1 } : noUsage()
  }

  async abort(repositoryPath: string, sessionId: string): Promise<boolean> {
    this.aborts.push({ repositoryPath, sessionId })
    return this.abortResult
  }

  async release(repositoryPath: string): Promise<void> {
    this.released.push(repositoryPath)
  }

  async stopAll(): Promise<void> {
    this.stopped += 1
  }
}
