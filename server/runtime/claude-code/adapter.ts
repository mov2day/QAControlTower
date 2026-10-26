import type { RuntimeAdapter, RuntimeDriver, RuntimeIntrospection } from '../types.js'
import { ClaudeCodeMaterializer } from './materializer.js'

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
}

export function createClaudeCodeAdapter(
  options?: ConstructorParameters<typeof ClaudeCodeMaterializer>[0],
): RuntimeAdapter {
  return { id: 'claude-code', driver, materializer: new ClaudeCodeMaterializer(options), introspection }
}
