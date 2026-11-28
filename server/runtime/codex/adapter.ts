import { resolve } from 'node:path'
import type { Binding } from '../../../src/types.js'
import { describeLaunch, whichBinary } from '../launch.js'
import type { RuntimeAdapter, RuntimeDriver, RuntimeIntrospection, RuntimeModel } from '../types.js'
import { createCodexDriver } from './driver.js'
import { towerCodexHome } from './driver-home.js'
import { discoverCodexMcp, userCodexHome } from './mcp-discovery.js'
import { discoverCodexPluginsLive, readCodexPluginServers } from './plugins.js'
import { installTowerPlugins } from './plugin-sync.js'
import { discoverCodexApps } from './connectors.js'
import { CodexMaterializer } from './materializer.js'
import { queryCodex, readCodexConfig, type CodexQueryOptions } from './readback.js'
import type { TomlTable } from './toml.js'
import { codexVersion } from './version.js'

export interface CodexAdapterOptions {
  /** Codex's configuration folder; defaults to the Tower's own home. */
  codexHome?: string
  /** The person's own Codex folder, read only to list servers; defaults to `CODEX_HOME` or `~/.codex`. */
  userCodexHome?: string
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
  const materializer = new CodexMaterializer({ ...query, userCodexHome: options.userCodexHome })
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
    /**
     * Servers from Codex's effective configuration for the Tower, plus the person's own, listed for information.
     * Local servers are started briefly to list their tools.
     */
    mcpServers: async (repositoryPath) => {
      // Codex refuses a home that does not exist yet (the Tower's, before its first sign-in). The person's own
      // servers can still be listed then, so a failed read is not a failed discovery.
      const response = await readCodexConfig(repositoryPath, query).catch(() => null)
      return discoverCodexMcp({
        repositoryPath,
        effective: (((response?.config ?? {}) as TomlTable).mcp_servers ?? {}) as Record<string, TomlTable>,
        towerHome: codexHomeOf(options),
        userHome: options.userCodexHome ?? userCodexHome(),
        pluginServers: await readCodexPluginServers(options.userCodexHome ?? userCodexHome()),
      })
    },
    /** Plugins in the person's own Codex folder, with Codex's own enabled state. */
    plugins: (repositoryPath) =>
      discoverCodexPluginsLive(options.userCodexHome ?? userCodexHome(), repositoryPath, command),
    connectors: (repositoryPath) =>
      discoverCodexApps(repositoryPath, { codexHome: options.userCodexHome ?? userCodexHome(), command }),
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
  const materializer = new CodexMaterializer({
    codexHome: options.codexHome,
    command: options.command,
    userCodexHome: options.userCodexHome,
  })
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
        plugins: async (repositoryPath) => {
          const ids = (options.binding?.(repositoryPath)?.pluginAccess ?? []).map((entry) => entry.id)
          if (ids.length === 0) return []
          const { plugins } = await installTowerPlugins({
            ids,
            userHome: options.userCodexHome ?? userCodexHome(),
            query: { codexHome: options.codexHome, command: options.command },
            cwd: repositoryPath,
          })
          return plugins
        },
      }),
    materializer,
    introspection: createCodexIntrospection(options),
  }
}
