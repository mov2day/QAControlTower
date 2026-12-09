import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Binding } from '../../../src/types.js'
import { describeLaunch, whichBinary } from '../launch.js'
import type { RuntimeAdapter, RuntimeIntrospection } from '../types.js'
import { ClaudeCliDriver, type ClaudeCliDriverOptions } from './cli-driver.js'
import { ClaudeCodeMaterializer } from './materializer.js'
import { discoverClaudeMcpServers, type ClaudeMcpLocations } from './mcp-config.js'
import { CLAUDE_MODELS } from './models.js'
import { discoverClaudeConnectors } from './connectors.js'
import { discoverClaudePlugins } from './plugins.js'
import { claudeCodeVersion } from './verify.js'

/**
 * Both launch paths use the person's own `claude` and its login. Tower-driven runs read no setting source,
 * so the configuration home matters only for the login there.
 */
const introspectionFor = (locations?: ClaudeMcpLocations): RuntimeIntrospection => ({
  // Full ids only: an alias is resolved from the machine's settings and can run another model.
  models: async () => CLAUDE_MODELS.map(({ id, name }) => ({ id, provider: 'anthropic', name })),
  mcpServers: (repositoryPath) => discoverClaudeMcpServers(repositoryPath, locations),
  connectors: (repositoryPath) => discoverClaudeConnectors(repositoryPath),
  plugins: (repositoryPath) =>
    discoverClaudePlugins(
      repositoryPath,
      typeof locations === 'object' ? { home: locations.home, configDir: locations.configDir, managedDir: locations.managedDir } : {},
    ),
  launchContext: async (repositoryPath, path) =>
    describeLaunch({
      runtime: 'claude-code',
      version: await claudeCodeVersion(repositoryPath),
      binary: whichBinary('claude'),
      launchPath: path,
      cwd: repositoryPath,
      configHome: process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'),
      trust: 'not-applicable',
    }),
})

/** The live Claude Code binding for a repository, if any. */
export function claudeBindingFor(bindings: Binding[], repositoryPath: string): Binding | null {
  const target = resolve(repositoryPath)
  return (
    bindings.find(
      (binding) =>
        binding.runtime === 'claude-code' &&
        binding.status !== 'revoked' &&
        resolve(binding.repositoryPath) === target,
    ) ?? null
  )
}

export function createClaudeCodeAdapter(
  options: ConstructorParameters<typeof ClaudeCodeMaterializer>[0] & {
    driver?: Partial<ClaudeCliDriverOptions>
    /** Where MCP servers are read from; the person's own folders when absent. */
    mcpLocations?: ClaudeMcpLocations
  } = {},
): RuntimeAdapter {
  const { driver: driverOptions, mcpLocations, ...materializerOptions } = options
  const driver = new ClaudeCliDriver({ binding: () => null, ...driverOptions })
  return {
    id: 'claude-code',
    driver,
    materializer: new ClaudeCodeMaterializer(materializerOptions),
    introspection: introspectionFor(mcpLocations),
  }
}
