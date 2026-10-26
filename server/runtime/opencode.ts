import type { Usage } from '../../src/types.js'
import { commandsRun, failedToolCalls, sessionUsage, textOf, type InstancePool } from '../opencode-server.js'
import type { PromptRequest, RuntimeDriver, RuntimeSession, SessionEvidence, TurnResult } from './types.js'

/** Runs stage sessions on `opencode serve`, one process per repository, via the existing pool. */
export class OpenCodeDriver implements RuntimeDriver {
  constructor(private readonly pool: Pick<InstancePool, 'get' | 'release' | 'stopAll'>) {}

  async createSession(repositoryPath: string, title: string): Promise<RuntimeSession> {
    const instance = await this.pool.get(repositoryPath)
    const session = await instance.createSession(title)
    return { id: session.id }
  }

  async prompt(repositoryPath: string, sessionId: string, request: PromptRequest): Promise<TurnResult> {
    const instance = await this.pool.get(repositoryPath)
    const message = await instance.prompt(sessionId, request.agent, request.text, request.model)
    return { text: textOf(message) }
  }

  /**
   * OpenCode attaches file changes to user messages and failures to tool parts, so the evidence is read
   * back from the transcript. The order (diff, messages, then delegated sessions) is the one the
   * orchestrator always used.
   */
  async collect(repositoryPath: string, sessionId: string): Promise<SessionEvidence> {
    const instance = await this.pool.get(repositoryPath)
    const changed = await instance.diff(sessionId).catch(() => [])
    const messages = await instance.messages(sessionId).catch(() => [])
    return {
      changedFiles: changed.map((file) => ({
        file: file.file ?? file.path ?? '',
        status: file.status,
        patch: file.patch ?? file.diff ?? '',
      })),
      commands: commandsRun(messages),
      deniedCalls: failedToolCalls(messages),
      usage: await sessionUsage(instance, sessionId, messages),
    }
  }

  async usage(repositoryPath: string, sessionId: string): Promise<Usage> {
    const instance = await this.pool.get(repositoryPath)
    return sessionUsage(instance, sessionId)
  }

  async abort(repositoryPath: string, sessionId: string): Promise<boolean> {
    const instance = await this.pool.get(repositoryPath)
    return instance.abort(sessionId)
  }

  release(repositoryPath: string): Promise<void> {
    return this.pool.release(repositoryPath)
  }

  stopAll(): Promise<void> {
    return this.pool.stopAll()
  }
}
