import { homedir } from 'node:os'
import { join } from 'node:path'
import type { McpServerInfo } from '../../../src/types.js'
import { mcpReaderId } from '../../mcp.js'
import { describeLaunch, whichBinary } from '../launch.js'
import type { RuntimeAdapter, RuntimeDriver, RuntimeIntrospection, RuntimeModel } from '../types.js'
import { CodexMaterializer, mcpServersOf } from './materializer.js'
import { queryCodex, readCodexConfig, type CodexQueryOptions } from './readback.js'
import type { TomlTable } from './toml.js'
import { codexVersion } from './version.js'

const later = async (): Promise<never> => {
  throw new Error('The Codex driver arrives in phase 3c.')
}

/** Codex cannot run stages yet: only its in-repository files can be written and read back. */
export const codexDriverStub: RuntimeDriver = {
  createSession: later,
  prompt: later,
  collect: later,
  usage: later,
  abort: later,
  release: async () => undefined,
  stopAll: async () => undefined,
}

export interface CodexAdapterOptions {
  /** Codex's configuration folder; the person's own (`$CODEX_HOME` or `~/.codex`) when absent. Only ever read. */
  codexHome?: string
  command?: string
  driver?: RuntimeDriver
}

export const codexHomeOf = (options: CodexAdapterOptions = {}) =>
  options.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), '.codex')

interface CodexModel {
  id: string
  displayName?: string
  hidden?: boolean
}

export function createCodexIntrospection(options: CodexAdapterOptions = {}): RuntimeIntrospection {
  const command = options.command ?? 'codex'
  const query: CodexQueryOptions = { codexHome: options.codexHome, command }
  const materializer = new CodexMaterializer(query)
  return {
    /** Codex's model catalog (`model/list`): no model is called and no sign-in is needed. */
    models: async (repositoryPath) => {
      const models: RuntimeModel[] = []
      let cursor: string | null = null
      for (let page = 0; page < 10; page++) {
        const [reply] = await queryCodex(
          repositoryPath,
          [{ method: 'model/list', params: { cursor, limit: 100 } }],
          query,
        )
        if (reply.error) throw new Error(`Codex could not list its models: ${reply.error.message}`)
        const result = reply.result as { data: CodexModel[]; nextCursor: string | null }
        for (const model of result.data) {
          if (!model.hidden)
            models.push({ id: model.id, provider: 'openai', name: model.displayName ?? model.id })
        }
        cursor = result.nextCursor
        if (!cursor) break
      }
      return models
    },
    /** Servers from Codex's effective configuration; their tools are not started or listed here. */
    mcpServers: async (repositoryPath) => {
      const response = await readCodexConfig(repositoryPath, query)
      const servers = ((response.config as TomlTable).mcp_servers ?? {}) as Record<string, TomlTable>
      return mcpServersOf(response).map((name): McpServerInfo => ({
        name,
        readerId: mcpReaderId(name),
        type: servers[name]?.url ? 'remote' : 'local',
        enabled: servers[name]?.enabled !== false,
        tools: [],
        error: null,
      }))
    },
    /** Tower-driven runs do not depend on trust; a manual session does, so it is read back. */
    launchContext: async (repositoryPath, path) => {
      if (path === 'manual') {
        const response = await readCodexConfig(repositoryPath, query).catch(() => null)
        return { ...(await materializer.launch(repositoryPath, response)), configHome: codexHomeOf(options) }
      }
      return describeLaunch({
        runtime: 'codex',
        version: await codexVersion(repositoryPath, command),
        binary: whichBinary(command),
        launchPath: path,
        cwd: repositoryPath,
        configHome: codexHomeOf(options),
        trust: 'not-applicable',
      })
    },
  }
}

export function createCodexAdapter(options: CodexAdapterOptions = {}): RuntimeAdapter {
  return {
    id: 'codex',
    driver: options.driver ?? codexDriverStub,
    materializer: new CodexMaterializer({ codexHome: options.codexHome, command: options.command }),
    introspection: createCodexIntrospection(options),
  }
}
