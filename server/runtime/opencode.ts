import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  Binding,
  DeploymentResult,
  LaunchContext,
  LaunchPath,
  McpServerInfo,
  Usage,
} from '../../src/types.js'
import type { PluginPolicy } from '../policy.js'
import { deployBinding, readPolicyFile, renewPolicy, revokeInRepo, type RenewResult } from '../deploy.js'
import { discoverMcpServers } from '../mcp.js'
import { openCodeVersion } from '../opencode-cli.js'
import { describeLaunch, whichBinary } from './launch.js'
import { commandsRun, failedToolCalls, sessionUsage, textOf, type InstancePool } from '../opencode-server.js'
import type {
  DeployRequest,
  PromptRequest,
  RuntimeAdapter,
  RuntimeDriver,
  RuntimeIntrospection,
  RuntimeMaterializer,
  RuntimeModel,
  RuntimeSession,
  SessionEvidence,
  TurnResult,
} from './types.js'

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
    if (request.model?.includes('/')) {
      const providerId = request.model.split('/')[0]
      const { providers } = await instance.providers().catch(() => {
        throw new Error(
          'OpenCode provider authentication could not be checked, so no model request was sent.',
        )
      })
      const provider = providers.find((entry) => entry.id === providerId)
      if (provider?.source === 'api' || provider?.source === 'env') {
        throw new Error(
          `OpenCode reports ${providerId} as using ${provider.source === 'api' ? 'an API credential' : 'environment-based credentials'}. The Tower requires subscription authentication, so this model request was not sent.`,
        )
      }
    }
    const message = await instance.prompt(sessionId, request.agent, request.text, request.model)
    const { providerID, modelID, role } = message.info
    return {
      text: textOf(message),
      ...(role === 'assistant' && providerID && modelID ? { observedModel: `${providerID}/${modelID}` } : {}),
    }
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

/** Writes `.opencode/**` (config, signed policy, plugin, commands, skills) and reads it back with `opencode debug agent`. */
export class OpenCodeMaterializer implements RuntimeMaterializer {
  deploy(request: DeployRequest): Promise<DeploymentResult> {
    return deployBinding(
      request.binding,
      request.skills,
      request.towerUrl,
      request.pluginSecret,
      request.orgDeny,
    )
  }

  readPolicy(repositoryPath: string): Promise<PluginPolicy | null> {
    return readPolicyFile(repositoryPath)
  }

  renewPolicy(
    binding: Binding,
    secret: string,
    orgDeny: { reason: string; at: string } | null,
    now?: Date,
    force?: boolean,
  ): Promise<RenewResult> {
    return renewPolicy(binding, secret, orgDeny, now, force)
  }

  revoke(binding: Binding, towerUrl: string, secret: string): Promise<void> {
    return revokeInRepo(binding, towerUrl, secret)
  }
}

export class OpenCodeIntrospection implements RuntimeIntrospection {
  constructor(
    private readonly pool: Pick<InstancePool, 'get'>,
    private readonly version: (cwd: string) => Promise<string | null> = openCodeVersion,
  ) {}

  async launchContext(repositoryPath: string, path: LaunchPath): Promise<LaunchContext> {
    return describeLaunch({
      runtime: 'opencode',
      version: await this.version(repositoryPath),
      binary: whichBinary('opencode'),
      launchPath: path,
      cwd: repositoryPath,
      configHome: join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'opencode'),
      trust: 'not-applicable',
    })
  }

  async models(repositoryPath: string): Promise<RuntimeModel[]> {
    const instance = await this.pool.get(repositoryPath)
    const { providers } = await instance.providers()
    return providers.flatMap((provider) =>
      Object.entries(provider.models ?? {}).map(([id, model]) => ({
        id: `${provider.id}/${id}`,
        provider: provider.id,
        name: model.name ?? id,
      })),
    )
  }

  mcpServers(repositoryPath: string): Promise<McpServerInfo[]> {
    return discoverMcpServers(repositoryPath)
  }
}

export function createOpenCodeAdapter(pool: InstancePool): RuntimeAdapter {
  return {
    id: 'opencode',
    driver: new OpenCodeDriver(pool),
    materializer: new OpenCodeMaterializer(),
    introspection: new OpenCodeIntrospection(pool),
  }
}
