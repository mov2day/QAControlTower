import { homedir } from 'node:os'
import { join } from 'node:path'
import { describeLaunch, whichBinary } from '../launch.js'
import type { RuntimeAdapter, RuntimeDriver, RuntimeIntrospection } from '../types.js'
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
  /** Codex's configuration folder; the person's own (`$CODEX_HOME` or `~/.codex`) when absent. */
  codexHome?: string
  command?: string
  driver?: RuntimeDriver
}

export const codexHomeOf = (options: CodexAdapterOptions = {}) =>
  options.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), '.codex')

export function createCodexIntrospection(options: CodexAdapterOptions = {}): RuntimeIntrospection {
  const command = options.command ?? 'codex'
  return {
    models: async () => [],
    mcpServers: async () => [],
    launchContext: async (repositoryPath, path) =>
      describeLaunch({
        runtime: 'codex',
        version: await codexVersion(repositoryPath, command),
        binary: whichBinary(command),
        launchPath: path,
        cwd: repositoryPath,
        configHome: codexHomeOf(options),
        trust: path === 'tower' ? 'not-applicable' : 'unknown',
      }),
  }
}

export function createCodexAdapter(options: CodexAdapterOptions = {}): RuntimeAdapter {
  return {
    id: 'codex',
    driver: options.driver ?? codexDriverStub,
    materializer: {
      deploy: later,
      readPolicy: async () => null,
      renewPolicy: later,
      revoke: later,
    },
    introspection: createCodexIntrospection(options),
  }
}
