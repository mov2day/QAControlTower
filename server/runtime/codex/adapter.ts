import { resolve } from 'node:path'
import type { Binding, McpServerInfo } from '../../../src/types.js'
import { mcpReaderId } from '../../mcp.js'
import { describeLaunch, whichBinary } from '../launch.js'
import type { RuntimeAdapter, RuntimeDriver, RuntimeIntrospection, RuntimeModel } from '../types.js'
import { createCodexDriver } from './driver.js'
import { towerCodexHome } from './driver-home.js'
import { CodexMaterializer, mcpServersOf } from './materializer.js'
import { queryCodex, readCodexConfig, type CodexQueryOptions } from './readback.js'
import type { TomlTable } from './toml.js'
import { codexVersion } from './version.js'

export interface CodexAdapterOptions {
  /** Codex's configuration folder; defaults to the Tower's own home. */
  codexHome?: string
  command?: string
  driver?: RuntimeDriver
  /** The binding a repository is governed by; the driver takes each stage's instructions from it. */
  binding?(repositoryPath: string): Binding | null | undefined
}

/** The live Codex binding for a repository, if any. */
export function codexBindingFor(bindings: Binding[], repositoryPath: string): Binding | null {
  const target = resolve(repositoryPath)
  return (
    bindings.find(
      (binding) =>
        binding.runtime === 'codex' &&
        binding.status !== 'revoked' &&
        resolve(binding.repositoryPath) === target,
    ) ?? null
  )
}

export const codexHomeOf = (options: CodexAdapterOptions = {}) => options.codexHome ?? towerCodexHome()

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
  const materializer = new CodexMaterializer({ codexHome: options.codexHome, command: options.command })
  return {
    id: 'codex',
    // Stages run from the Tower's own Codex home (driver-home.ts). The policy is the one deployed at publish,
    // as for the other runtimes, so the
    // organisation narrowing and an emergency deny reach Tower-driven runs the same way.
    driver:
      options.driver ??
      createCodexDriver({
        policyFor: (repositoryPath) => materializer.readPolicy(repositoryPath),
        binding: options.binding ?? (() => null),
      }),
    materializer,
    introspection: createCodexIntrospection(options),
  }
}
