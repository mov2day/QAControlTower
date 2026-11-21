import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { towerCodexHome } from './driver-home.js'
import type { LaunchContext } from '../../../src/types.js'
import type { CodexSetting } from './compile.js'
import { getPath, renderKey, type TomlTable, type TomlValue } from './toml.js'

/**
 * What Codex itself resolved for a repository, read with `config/read` (no model call), kept as a
 * **publish-time snapshot**: it describes one invocation with one `CODEX_HOME` and one trust state, and a later
 * session started with other flags may differ. Never presented as proof that a session enforced anything.
 */

export interface RpcReply {
  result?: unknown
  error?: { code?: number; message: string }
}

export interface CodexQueryOptions {
  /** Codex's configuration folder; defaults to the Tower's own home. */
  codexHome?: string
  command?: string
  timeoutMs?: number
}

/**
 * Starts `codex app-server` in `cwd`, makes the calls in order and stops it. A minimal client for reads; the
 * Tower-driven driver (phase 3c) has its own.
 */
export function queryCodex(
  cwd: string,
  calls: Array<{ method: string; params: unknown }>,
  options: CodexQueryOptions = {},
): Promise<RpcReply[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(options.command ?? 'codex', ['app-server'], {
      cwd,
      env: { ...process.env, CODEX_HOME: options.codexHome ?? towerCodexHome() },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const waits = new Map<number, (reply: RpcReply) => void>()
    let buffer = ''
    let settled = false
    const finish = (error: Error | null, replies?: RpcReply[]) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill()
      if (error) reject(error)
      else resolve(replies!)
    }
    const timer = setTimeout(
      () => finish(new Error('Codex did not answer in time.')),
      options.timeoutMs ?? 30_000,
    )
    child.stdin.on('error', () => undefined)
    child.on('error', (error) => finish(new Error(`Codex could not be started: ${error.message}`)))
    child.on('exit', () => finish(new Error('Codex stopped before answering.')))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        try {
          const message = JSON.parse(line) as { id?: number } & RpcReply
          if (typeof message.id === 'number') waits.get(message.id)?.(message)
        } catch {
          // Not a protocol line.
        }
      }
    })
    let next = 0
    const call = (method: string, params: unknown) =>
      new Promise<RpcReply>((done) => {
        const id = ++next
        waits.set(id, done)
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    void (async () => {
      const init = await call('initialize', {
        clientInfo: { name: 'control-tower', version: '1' },
        capabilities: { experimentalApi: true },
      })
      if (init.error) return finish(new Error(`Codex refused to start a session: ${init.error.message}`))
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized' })}\n`)
      const replies: RpcReply[] = []
      for (const entry of calls) replies.push(await call(entry.method, entry.params))
      finish(null, replies)
    })()
  })
}

export type LayerSource = { type: string; dotCodexFolder?: string; file?: string } & Record<string, unknown>

export interface ConfigLayer {
  name: LayerSource
  version: string
  config: unknown
  disabledReason: string | null
}

export interface ConfigReadResponse {
  config: TomlTable
  origins: Record<string, { name: LayerSource; version: string } | undefined>
  layers: ConfigLayer[] | null
}

export async function readCodexConfig(
  repositoryPath: string,
  options: CodexQueryOptions = {},
): Promise<ConfigReadResponse> {
  const [reply] = await queryCodex(
    repositoryPath,
    [{ method: 'config/read', params: { cwd: repositoryPath, includeLayers: true } }],
    options,
  )
  if (reply.error) throw new Error(`Codex could not read its configuration: ${reply.error.message}`)
  return reply.result as ConfigReadResponse
}

export type CodexTrust = 'trusted' | 'untrusted' | 'unknown'

const projectLayerOf = (response: ConfigReadResponse, repositoryPath: string) =>
  (response.layers ?? []).find(
    (layer) => layer.name.type === 'project' && layer.name.dotCodexFolder === join(repositoryPath, '.codex'),
  )

/** Trusted when Codex loads the repository's `.codex` layer; untrusted when it lists it as disabled. */
export function trustOf(response: ConfigReadResponse, repositoryPath: string): CodexTrust {
  const layer = projectLayerOf(response, repositoryPath)
  if (!layer) return 'unknown'
  return layer.disabledReason ? 'untrusted' : 'trusted'
}

export type KeyStatus = 'from-project' | 'overridden' | 'missing' | 'not-loaded'

export interface SnapshotKey {
  key: string
  expected: TomlValue
  actual: TomlValue | null
  /** The layer the value came from (`project`, `user`, `sessionFlags`, `mdm`…), or null when none. */
  origin: string | null
  /** Codex's hash of that layer's content. */
  layerVersion: string | null
  status: KeyStatus
}

export interface CodexSnapshot {
  kind: 'publish-time-snapshot'
  launch: LaunchContext
  trust: CodexTrust
  keys: SnapshotKey[]
  layers: Array<{ source: string; version: string; disabledReason: string | null }>
  problems: string[]
  warnings: string[]
}

export const NOT_TRUSTED = 'Not enforced: project not trusted in Codex.'

/** What a person can still do in their own session; stated on every snapshot. */
export const CODEX_MANUAL_LIMITS = [
  'This is a publish-time snapshot of one Codex invocation; a later session may start with other flags or trust.',
  'A person can still loosen a session (--sandbox, -c, --dangerously-bypass-approvals-and-sandbox, or not trusting the project); only an administrator requirements.toml prevents it.',
  'Temporary folders (/tmp and $TMPDIR) stay writable in a workspace-write session.',
  'The Codex app can change a thread’s workspace roots between turns; the Tower names the repository itself as writable so that does not make it read-only.',
  'Stage order, reviews and per-stage authority are not enforced in a Codex session (one sandbox for the whole session).',
]

const sourceLabel = (source: LayerSource) => source.type

const sameValue = (path: string[], expected: TomlValue, actual: unknown) => {
  if (JSON.stringify(expected) === JSON.stringify(actual)) return true
  // Codex reports an agent's config file as the absolute path it resolved.
  return (
    path[path.length - 1] === 'config_file' &&
    typeof actual === 'string' &&
    typeof expected === 'string' &&
    actual.endsWith(`/${expected}`)
  )
}

/** Where a key's value came from: Codex's own origins, else the highest layer that holds it. */
function originOf(response: ConfigReadResponse, path: string[]) {
  const named = response.origins[path.join('.')]
  if (named) return { origin: sourceLabel(named.name), version: named.version }
  for (const layer of response.layers ?? []) {
    if (layer.disabledReason) continue
    if (getPath((layer.config ?? {}) as TomlTable, path) !== undefined) {
      return { origin: sourceLabel(layer.name), version: layer.version }
    }
  }
  return { origin: null, version: null }
}

export function snapshotOf(
  response: ConfigReadResponse,
  settings: CodexSetting[],
  launch: LaunchContext,
  repositoryPath: string,
): CodexSnapshot {
  const trust = trustOf(response, repositoryPath)
  const problems: string[] = []
  const warnings: string[] = []
  const keys: SnapshotKey[] = settings.map(({ path, value }) => {
    const actual = getPath(response.config ?? {}, path)
    const { origin, version } = originOf(response, path)
    const base = {
      key: renderKey(path),
      expected: value,
      actual: actual ?? null,
      origin,
      layerVersion: version,
    }
    if (trust !== 'trusted') return { ...base, status: 'not-loaded' as const }
    if (actual === undefined) return { ...base, status: 'missing' as const }
    if (origin === 'project' && sameValue(path, value, actual))
      return { ...base, status: 'from-project' as const }
    return { ...base, status: 'overridden' as const }
  })

  if (trust === 'untrusted') {
    const reason = projectLayerOf(response, repositoryPath)?.disabledReason
    warnings.push(
      `${NOT_TRUSTED} Codex ignores .codex/config.toml until the person trusts this project (${reason ?? 'the project layer is disabled'}). The Tower does not edit the person's Codex configuration.`,
    )
  } else if (trust === 'unknown') {
    warnings.push(
      `${NOT_TRUSTED} Codex did not list ${join(repositoryPath, '.codex')} as a project layer, so none of its keys apply.`,
    )
  } else {
    for (const key of keys) {
      if (key.status === 'missing') problems.push(`Codex did not resolve ${key.key}.`)
      if (key.status === 'overridden') {
        problems.push(
          `${key.key} resolves to ${JSON.stringify(key.actual)} from the ${key.origin ?? 'unknown'} layer, not the Tower's ${JSON.stringify(key.expected)}.`,
        )
      }
    }
  }
  warnings.push(...CODEX_MANUAL_LIMITS)
  return {
    kind: 'publish-time-snapshot',
    launch,
    trust,
    keys,
    layers: (response.layers ?? []).map((layer) => ({
      source: sourceLabel(layer.name),
      version: layer.version,
      disabledReason: layer.disabledReason,
    })),
    problems,
    warnings,
  }
}
