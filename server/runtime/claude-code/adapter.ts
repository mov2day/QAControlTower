import { homedir } from 'node:os'
import { join } from 'node:path'
import { describeLaunch, whichBinary } from '../launch.js'
import type { RuntimeAdapter, RuntimeDriver, RuntimeIntrospection } from '../types.js'
import { ClaudeCodeMaterializer } from './materializer.js'
import { claudeCodeVersion } from './verify.js'

const later = async (): Promise<never> => {
  throw new Error('The Claude Code driver arrives in phase 3.')
}

/** Claude Code cannot run stages yet: only its configuration can be written and checked. */
const driver: RuntimeDriver = {
  createSession: later,
  prompt: later,
  collect: later,
  usage: later,
  abort: later,
  release: async () => undefined,
  stopAll: async () => undefined,
}

/** Aliases Claude Code accepts; a model id Claude Code can run is a Claude model. */
const introspection: RuntimeIntrospection = {
  models: async () =>
    ['sonnet', 'opus', 'haiku', 'fable'].map((id) => ({ id, provider: 'anthropic', name: id })),
  mcpServers: async () => [],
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
}

export function createClaudeCodeAdapter(
  options?: ConstructorParameters<typeof ClaudeCodeMaterializer>[0],
): RuntimeAdapter {
  return { id: 'claude-code', driver, materializer: new ClaudeCodeMaterializer(options), introspection }
}
