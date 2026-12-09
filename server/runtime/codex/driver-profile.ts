import { createHash } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import type { PluginPolicy } from '../../policy.js'
import type { StageSandbox } from '../executor.js'

/**
 * The operating-system authority of one Codex stage, compiled from the signed policy. Codex enforces it as a
 * permission profile (adapters-scoping.md §15.1, P2): `:read-only` as the base, so every file edit becomes an
 * approval request the Tower decides per path; the agent's denied reads as `deny` entries, so secrets are
 * refused by the sandbox and not only by a rule; the temp folders read-only, because `:workspace` leaves them
 * writable. The network is off, as `:read-only` has it.
 */

/** Read denials made absolute under the repository; absolute patterns stay as written. */
export function stageSandbox(
  policy: PluginPolicy,
  agentId: string,
  root: string,
  writableRoots: string[] = [],
): StageSandbox {
  const rules = policy.agents[agentId] ?? policy.floor
  const deniedReads = rules.read.deny.map((pattern) => (isAbsolute(pattern) ? pattern : join(root, pattern)))
  return { writableRoots, deniedReads: [...new Set(deniedReads)], network: false }
}

/**
 * A profile id Codex accepts as a TOML key, stable per agent and, when given, per repository: one Tower Codex
 * home serves every repository, so profiles of different repositories must not collide.
 */
export function profileId(agentId: string, repositoryPath?: string): string {
  const agent = agentId.replace(/[^A-Za-z0-9_]/g, '_')
  if (!repositoryPath) return `ct_${agent}`
  return `ct_${createHash('sha256').update(repositoryPath).digest('hex').slice(0, 10)}_${agent}`
}

const tomlString = (value: string) => JSON.stringify(value)

export function permissionProfileToml(id: string, sandbox: StageSandbox): string {
  return [
    `[permissions.${id}]`,
    'extends = ":read-only"',
    `[permissions.${id}.filesystem]`,
    ...sandbox.writableRoots.map((root) => `${tomlString(root)} = "write"`),
    ...sandbox.deniedReads.map((path) => `${tomlString(path)} = "deny"`),
    '":tmpdir" = "read"',
    '":slash_tmp" = "read"',
    '',
  ].join('\n')
}

/**
 * The whole `config.toml` of a Tower-owned Codex home. `multi_agent = false` is written for the record; P2
 * showed it does not remove the sub-agent tools on gpt-6 models, so nothing relies on it.
 */
export function codexConfigToml(
  profiles: { id: string; sandbox: StageSandbox }[],
  plugins: { id: string; marketplace: string; source: string }[] = [],
): string {
  return [
    '# Written by QA Control Tower. Do not edit: it is rewritten before the app-server starts.',
    'default_permissions = ":read-only"',
    'web_search = "disabled"',
    '',
    '[features]',
    'multi_agent = false',
    '',
    ...profiles.map(({ id, sandbox }) => permissionProfileToml(id, sandbox)),
    // Plugins the repository allowed, installed into this home by `installTowerPlugins`.
    ...[...new Map(plugins.filter((plugin) => plugin.source).map((plugin) => [plugin.marketplace, plugin])).values()].flatMap((plugin) => [
      `[marketplaces.${JSON.stringify(plugin.marketplace)}]`,
      'source_type = "local"',
      `source = ${tomlString(plugin.source)}`,
      '',
    ]),
    ...plugins.flatMap((plugin) => [`[plugins.${tomlString(plugin.id)}]`, 'enabled = true', '']),
  ].join('\n')
}
