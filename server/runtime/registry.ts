import { DEFAULT_RUNTIME, type Binding, type RuntimeId } from '../../src/types.js'
import type { RuntimeAdapter, RuntimeDriver } from './types.js'

export interface Runtimes {
  forId(id: RuntimeId): RuntimeAdapter
  forBinding(binding: Pick<Binding, 'runtime'>): RuntimeAdapter
  stopAll(): Promise<void>
}

/** A binding recorded before runtimes existed has no `runtime`; it is an OpenCode binding. */
export const runtimeOf = (binding: Pick<Binding, 'runtime'>): RuntimeId => binding.runtime ?? DEFAULT_RUNTIME

export function createRuntimes(adapters: RuntimeAdapter[]): Runtimes {
  const byId = new Map(adapters.map((adapter) => [adapter.id, adapter]))
  const forId = (id: RuntimeId): RuntimeAdapter => {
    const adapter = byId.get(id)
    if (!adapter) throw new Error(`Unsupported runtime "${id}".`)
    return adapter
  }
  return {
    forId,
    forBinding: (binding) => forId(runtimeOf(binding)),
    stopAll: async () => {
      for (const adapter of adapters) await adapter.driver.stopAll()
    },
  }
}

const unavailable = (what: string) => async (): Promise<never> => {
  throw new Error(`${what} is not available on this runtime registry.`)
}

/** A registry around one driver, for tests of code that only runs stages. */
export function staticRuntimes(driver: RuntimeDriver, id: RuntimeId = DEFAULT_RUNTIME): Runtimes {
  return createRuntimes([
    {
      id,
      driver,
      materializer: {
        deploy: unavailable('Deploy'),
        readPolicy: unavailable('Reading the policy'),
        renewPolicy: unavailable('Renewing the policy'),
        revoke: unavailable('Revoking'),
      },
      introspection: {
        models: unavailable('Model discovery'),
        mcpServers: unavailable('MCP discovery'),
        launchContext: unavailable('Describing the launch'),
      },
    },
  ])
}
