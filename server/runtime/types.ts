import type {
  Binding,
  CommandRecord,
  DeploymentResult,
  LaunchContext,
  LaunchPath,
  ConnectorInfo,
  McpServerInfo,
  PluginInfo,
  RuntimeId,
  SkillRef,
  Usage,
} from '../../src/types.js'
import type { PluginPolicy } from '../policy.js'
import type { RenewResult } from './policy-file.js'

/**
 * What the Tower needs from an agent runtime. The orchestrator, the stage reviewer and the API talk to
 * these interfaces only; everything specific to one runtime lives in its adapter.
 */

export interface RuntimeSession {
  id: string
}

export interface PromptRequest {
  agent: string
  text: string
  model?: string | null
  /** Observed runtime activity, delivered while the stage is running. */
  onToolEvent?: (event: RuntimeToolEvent) => void
}

export interface RuntimeToolEvent {
  tool: string
  target: string
  status: 'started' | 'completed' | 'failed' | 'denied'
  /** Correlates a runtime-reported start and completion. */
  callId?: string
  exitCode?: number | null
  exitSource?: 'runtime' | 'tower-executor' | 'unknown'
  enforcement?: 'runtime-sandbox' | 'tower-executor' | 'unknown'
}

export interface TurnResult {
  text: string
  /** Runtime-reported model on the assistant message, when provided. */
  observedModel?: string
}

/** A file a session changed, with the path exactly as the runtime reported it. */
export interface ChangedFile {
  file: string
  status?: string
  patch: string
}

/** A tool call the runtime refused, read back from the session transcript. */
export interface DeniedCall {
  tool: string
  target: string
  detail: string
}

/** What a finished session left behind, in the runtime-neutral form the stage records need. */
export interface SessionEvidence {
  changedFiles: ChangedFile[]
  commands: CommandRecord[]
  deniedCalls: DeniedCall[]
  usage: Usage
}

/** Runs sessions for pipeline stages and reads back what happened. */
export interface RuntimeDriver {
  createSession(repositoryPath: string, title: string): Promise<RuntimeSession>
  /** Resolves with the assistant's reply; a provider error is thrown, never returned as an empty reply. */
  prompt(repositoryPath: string, sessionId: string, request: PromptRequest): Promise<TurnResult>
  /** Never throws for missing evidence: a session that left none yields empty lists. */
  collect(repositoryPath: string, sessionId: string): Promise<SessionEvidence>
  /** Usage alone, for sessions (reviews) whose files and commands are not recorded. */
  usage(repositoryPath: string, sessionId: string): Promise<Usage>
  abort(repositoryPath: string, sessionId: string): Promise<boolean>
  /** Drops the runtime process for a repository so the next session reads fresh configuration. */
  release(repositoryPath: string): Promise<void>
  stopAll(): Promise<void>
}

export interface DeployRequest {
  binding: Binding
  skills: SkillRef[]
  towerUrl: string
  pluginSecret: string
  orgDeny: { reason: string; at: string } | null
}

/** Writes policy into a repository in the runtime's own format and reads back what resolved. */
export interface RuntimeMaterializer {
  deploy(request: DeployRequest): Promise<DeploymentResult>
  readPolicy(repositoryPath: string): Promise<PluginPolicy | null>
  renewPolicy(
    binding: Binding,
    secret: string,
    orgDeny: { reason: string; at: string } | null,
    now?: Date,
    force?: boolean,
  ): Promise<RenewResult>
  revoke(binding: Binding, towerUrl: string, secret: string): Promise<void>
}

export interface RuntimeModel {
  id: string
  provider: string
  name: string
}

export interface RuntimeIntrospection {
  models(repositoryPath: string): Promise<RuntimeModel[]>
  mcpServers(repositoryPath: string): Promise<McpServerInfo[]>
  /** Plugins the runtime has installed for the person, with the runtime's own enabled state. Optional: not every runtime has plugins. */
  plugins?(repositoryPath: string): Promise<PluginInfo[]>
  /** Connectors and apps the person's account has with the runtime. Optional. */
  connectors?(repositoryPath: string): Promise<ConnectorInfo[]>
  /** How the runtime would be started for this repository on this path, now. */
  launchContext(repositoryPath: string, path: LaunchPath): Promise<LaunchContext>
}

export interface RuntimeAdapter {
  id: RuntimeId
  driver: RuntimeDriver
  materializer: RuntimeMaterializer
  introspection: RuntimeIntrospection
}
