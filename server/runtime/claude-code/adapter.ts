import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Binding } from '../../../src/types.js'
import { describeLaunch, whichBinary } from '../launch.js'
import type { RuntimeAdapter, RuntimeIntrospection } from '../types.js'
import { ClaudeCodeDriver, type ClaudeCodeDriverOptions } from './driver.js'
import { ClaudeCodeMaterializer } from './materializer.js'
import { CLAUDE_MODELS } from './models.js'
import { bundledBinary, installedSdk } from './sdk.js'
import { claudeCodeVersion } from './verify.js'

/**
 * Tower-driven runs start the Claude Code binary bundled with the pinned Agent SDK; manual sessions use the
 * person's own `claude`. The two can differ, so each launch path reports its own version and binary.
 */
const introspection: RuntimeIntrospection = {
  // Full ids only: an alias is resolved from the machine's settings and can run another model.
  models: async () => CLAUDE_MODELS.map(({ id, name }) => ({ id, provider: 'anthropic', name })),
  mcpServers: async () => [],
  launchContext: async (repositoryPath, path) =>
    describeLaunch({
      runtime: 'claude-code',
      version: path === 'tower' ? installedSdk().claudeCodeVersion : await claudeCodeVersion(repositoryPath),
      binary: path === 'tower' ? bundledBinary() : whichBinary('claude'),
      launchPath: path,
      cwd: repositoryPath,
      configHome: path === 'tower' ? null : (process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')),
      trust: 'not-applicable',
    }),
}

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
    driver?: Partial<ClaudeCodeDriverOptions>
  } = {},
): RuntimeAdapter {
  const { driver: driverOptions, ...materializerOptions } = options
  const driver = new ClaudeCodeDriver({ binding: () => null, ...driverOptions })
  return {
    id: 'claude-code',
    driver,
    materializer: new ClaudeCodeMaterializer(materializerOptions),
    introspection,
  }
}
