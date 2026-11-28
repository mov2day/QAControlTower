import { constants } from 'node:fs'
import { access, chmod, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { Binding, DeploymentResult, LaunchContext } from '../../../src/types.js'
import { sha256 } from '../../hash.js'
import {
  COMPILER_VERSION,
  compilePluginPolicy,
  offlineOf,
  revokedSkillIds,
  signPolicy,
  type PluginPolicy,
} from '../../policy.js'
import { describeLaunch, whichBinary } from '../launch.js'
import {
  installSkillsAt,
  policyPathOf,
  readPolicyAt,
  renewPolicyAt,
  revokePolicyAt,
  unmountSkillsAt,
  type RenewResult,
} from '../policy-file.js'
import type { DeployRequest, RuntimeMaterializer } from '../types.js'
import { compileCodex, type CodexConfig } from './compile.js'
import { towerCodexHome } from './driver-home.js'
import { CODEX_LAYOUT } from './layout.js'
import { readMcpServerTable, serverDefinition, userCodexHome } from './mcp-discovery.js'
import { installTowerPlugins } from './plugin-sync.js'
import { discoverCodexPlugins, readCodexPluginServers } from './plugins.js'
import { InvalidCodexFileError, mergeAgentsMd, mergeCodexConfig, type CodexManifest } from './merge.js'
import {
  readCodexConfig,
  snapshotOf,
  trustOf,
  type CodexQueryOptions,
  type CodexSnapshot,
  type ConfigReadResponse,
} from './readback.js'
import type { TomlTable } from './toml.js'
import { codexVersion } from './version.js'

export const MANIFEST = '.codex/control-tower/managed.json'
export const SNAPSHOT = '.codex/control-tower/state/snapshot.json'
const CONFIG = '.codex/config.toml'
const AGENTS_MD = 'AGENTS.md'
const OWNED_GITIGNORE = 'state/\nsecret.json\n'

export interface CodexMaterializerOptions {
  /** Codex's configuration folder for readback; defaults to the Tower's own home. */
  codexHome?: string
  /** The person's own Codex folder, read for the definitions of servers they allow; defaults to `~/.codex`. */
  userCodexHome?: string
  command?: string
  version?: (cwd: string) => Promise<string | null>
  /** Installs allowed plugins into the Tower's home; replaced in tests. */
  installPlugins?: typeof installTowerPlugins
  readConfig?: (repositoryPath: string, options: CodexQueryOptions) => Promise<ConfigReadResponse>
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

const write = async (repo: string, relative: string, content: string, mode?: number) => {
  const target = join(repo, relative)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content, mode === undefined ? 'utf8' : { encoding: 'utf8', mode })
  if (mode !== undefined) await chmod(target, mode)
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/** MCP servers Codex knows for this repository, from its effective configuration. */
export const mcpServersOf = (response: ConfigReadResponse | null): string[] =>
  Object.keys(((response?.config ?? {}) as TomlTable).mcp_servers ?? {})

/**
 * Servers the Tower itself wrote a definition for (a command or address in the manifest). They are not Codex's own,
 * so they are never "switched off" with a bare `enabled = false`, which would leave an invalid entry.
 */
export const injectedServers = (previous: CodexManifest | null): string[] => [
  ...new Set(
    (previous?.settings ?? [])
      .filter((entry) => entry.path[0] === 'mcp_servers' && ['command', 'url'].includes(entry.path[2]))
      .map((entry) => entry.path[1]),
  ),
]

/**
 * Writes Codex's own files (`.codex/config.toml`, `.codex/agents`, `.codex/skills`, an `AGENTS.md` section) plus
 * the signed policy, merging into the person's own files and refusing before the first write when it cannot.
 * Then asks Codex what it resolved using the Tower's home and keeps that as a publish-time snapshot.
 */
export class CodexMaterializer implements RuntimeMaterializer {
  constructor(private readonly options: CodexMaterializerOptions = {}) {}

  private query(): CodexQueryOptions {
    return { codexHome: this.options.codexHome, command: this.options.command }
  }

  private async readConfig(repo: string): Promise<ConfigReadResponse> {
    return (this.options.readConfig ?? readCodexConfig)(repo, this.query())
  }

  /** How a manual session would start here now, with the trust Codex reports. */
  async launch(repo: string, response: ConfigReadResponse | null): Promise<LaunchContext> {
    const command = this.options.command ?? 'codex'
    return describeLaunch({
      runtime: 'codex',
      version: await (this.options.version ?? ((cwd) => codexVersion(cwd, command)))(repo),
      binary: whichBinary(command),
      launchPath: 'manual',
      cwd: repo,
      configHome: this.options.codexHome ?? towerCodexHome(),
      trust: response ? trustOf(response, repo) : 'unknown',
    })
  }

  /** Merges the compiled keys and section into the person's files; throws before writing anything. */
  private async prepare(repo: string, config: CodexConfig, previous: CodexManifest | null) {
    const merged = mergeCodexConfig(await readText(join(repo, CONFIG)), config.settings, previous)
    const agentsMd = mergeAgentsMd(await readText(join(repo, AGENTS_MD)), config.agentsMd)
    return { merged, agentsMd }
  }

  async deploy(request: DeployRequest): Promise<DeploymentResult> {
    const { binding, skills, towerUrl, pluginSecret, orgDeny } = request
    const repo = await realpath(resolve(binding.repositoryPath))
    await access(repo, constants.R_OK | constants.W_OK)
    await access(join(repo, '.git'), constants.F_OK)

    const notes: string[] = []
    const before = await this.readConfig(repo).catch((error: Error) => {
      notes.push(
        `Codex could not list its MCP servers before publishing (${error.message}); none were switched off.`,
      )
      return null
    })
    // Allowed plugins are installed into the Tower's home now, so a plugin Codex cannot install is reported at
    // publish and not first discovered by a stage that runs without it.
    const pluginIds = (binding.pluginAccess ?? []).map((entry) => entry.id)
    if (pluginIds.length > 0) {
      const sync = await (this.options.installPlugins ?? installTowerPlugins)({
        ids: pluginIds,
        userHome: this.options.userCodexHome ?? userCodexHome(),
        query: this.query(),
        cwd: repo,
      })
      notes.push(...sync.notes)
    }
    const previous = JSON.parse((await readText(join(repo, MANIFEST))) ?? 'null') as CodexManifest | null
    const injected = injectedServers(previous)
    const own = (binding.mcpAccess ?? []).map((entry) => entry.server)
    const userHome = this.options.userCodexHome ?? userCodexHome()
    const userServers =
      own.length > 0
        ? {
            ...(await readCodexPluginServers(userHome)),
            ...(await readMcpServerTable(join(userHome, 'config.toml'))),
          }
        : {}
    const config = compileCodex(binding, {
      repositoryPath: repo,
      plugins: (await discoverCodexPlugins(userHome).catch(() => [])).map((plugin) => plugin.id),
      mcpServers: mcpServersOf(before).filter((name) => !injected.includes(name)),
      mcpDefinitions: Object.fromEntries(
        Object.entries(userServers)
          .filter(([name]) => own.includes(name))
          .map(([name, entry]) => [name, serverDefinition(entry)]),
      ),
    })
    // Everything that can refuse does so before the first byte is written.
    const { merged, agentsMd } = await this.prepare(repo, config, previous)
    const agentFiles = config.agents.map((agent) => agent.file)
    const owned = new Set(previous?.files ?? [])
    const refuse: string[] = []
    for (const file of agentFiles) {
      if (!owned.has(file) && (await readText(join(repo, file))) !== null) refuse.push(file)
    }
    if (refuse.length > 0) {
      throw new Error(
        `Refusing to overwrite files not written by the Control Tower: ${refuse.join(', ')}. Move or rename them, or remove the agent from the pipeline.`,
      )
    }

    // Recorded first, so a deploy that fails part-way never leaves files the next one would refuse.
    await write(
      repo,
      MANIFEST,
      json({
        schema: 1,
        settings: previous?.settings ?? [],
        files: [...new Set([...(previous?.files ?? []), ...agentFiles])],
      } satisfies CodexManifest),
    )

    const files: string[] = []
    const put = async (relative: string, content: string, mode?: number) => {
      await write(repo, relative, content, mode)
      files.push(relative)
    }
    const policy: PluginPolicy = {
      ...compilePluginPolicy(binding, towerUrl),
      ...(orgDeny ? { orgDeny } : {}),
    }
    await put('.codex/control-tower/policy.json', json(signPolicy(policy, pluginSecret, offlineOf(binding))))
    await put('.codex/control-tower/secret.json', `${JSON.stringify({ secret: pluginSecret })}\n`, 0o600)
    await put('.codex/control-tower/.gitignore', OWNED_GITIGNORE)
    for (const agent of config.agents) await put(agent.file, agent.content)

    const revoked = revokedSkillIds(binding)
    const selected = new Set(
      binding.agents.flatMap((agent) => agent.skills).filter((id) => !revoked.includes(id)),
    )
    const chosen = skills.filter((skill) => selected.has(skill.id))
    const installed = await installSkillsAt(repo, CODEX_LAYOUT, chosen)
    files.push(...installed)
    const unmounted = await unmountSkillsAt(repo, CODEX_LAYOUT, revoked)
    for (const stale of (previous?.files ?? []).filter(
      (file) => !agentFiles.includes(file) && file.startsWith('.codex/agents/'),
    )) {
      await rm(join(repo, stale), { force: true })
    }

    await put(AGENTS_MD, agentsMd)
    // The configuration goes last: a failure earlier leaves the person's Codex setup as it was.
    await put(CONFIG, merged.text)
    await put(MANIFEST, json({ schema: 1, settings: merged.settings, files: [...agentFiles, ...installed] }))

    const snapshot = await this.snapshot(repo, config)
    await write(repo, SNAPSHOT, json(snapshot))
    const problems = [...snapshot.problems]
    const warnings = [...config.warnings, ...notes, ...merged.changes, ...snapshot.warnings]
    return {
      repositoryPath: repo,
      policyVersion: binding.policyVersion,
      files,
      unmounted,
      compilerVersion: COMPILER_VERSION,
      deployedAt: new Date().toISOString(),
      skills: chosen.map((skill) => ({ id: skill.id, hash: skill.hash })),
      instructions: binding.agents.map((agent) => ({ agentId: agent.id, hash: sha256(agent.prompt) })),
      verification: {
        ok: problems.length === 0,
        checkedAt: snapshot.launch.at,
        agents: config.agents.map((agent) => ({
          agentId: agent.id,
          tools: {},
          rules: [],
          askRules: [],
          problems: [],
        })),
        problems,
        mode: 'readback',
        warnings,
        launch: snapshot.launch,
        keys: snapshot.keys.map((key) => ({
          key: key.key,
          value: key.actual === null ? null : JSON.stringify(key.actual),
          origin: key.origin,
          status: key.status,
        })),
      },
    }
  }

  /** Codex's own view of the repository now, against what the Tower wrote. */
  async snapshot(repo: string, config: CodexConfig): Promise<CodexSnapshot> {
    try {
      const response = await this.readConfig(repo)
      return snapshotOf(response, config.settings, await this.launch(repo, response), repo)
    } catch (error) {
      const launch = await this.launch(repo, null)
      return {
        kind: 'publish-time-snapshot',
        launch,
        trust: 'unknown',
        keys: [],
        layers: [],
        problems: [
          `Codex could not read back the configuration (${(error as Error).message}), so nothing it resolved is known.`,
        ],
        warnings: [],
      }
    }
  }

  readPolicy(repositoryPath: string): Promise<PluginPolicy | null> {
    return readPolicyAt(policyPathOf(repositoryPath, CODEX_LAYOUT))
  }

  renewPolicy(
    binding: Binding,
    secret: string,
    orgDeny: { reason: string; at: string } | null,
    now?: Date,
    force?: boolean,
  ): Promise<RenewResult> {
    return renewPolicyAt(
      policyPathOf(binding.repositoryPath, CODEX_LAYOUT),
      binding,
      secret,
      orgDeny,
      now,
      force,
    )
  }

  /**
   * Signs the revoked policy and, because a Codex session does not read that policy until hooks exist (phase 7),
   * also rewrites the Tower's keys to the revoked compile: read-only, the same denials, no agents.
   */
  async revoke(binding: Binding, towerUrl: string, secret: string): Promise<void> {
    await revokePolicyAt(policyPathOf(binding.repositoryPath, CODEX_LAYOUT), binding, towerUrl, secret)
    const repo = await realpath(resolve(binding.repositoryPath))
    const previous = JSON.parse((await readText(join(repo, MANIFEST))) ?? 'null') as CodexManifest | null
    const known = (previous?.settings ?? [])
      .filter((entry) => entry.path[0] === 'mcp_servers')
      .map((entry) => entry.path[1])
      .filter((name) => !injectedServers(previous).includes(name))
    const config = compileCodex(
      { ...binding, status: 'revoked' },
      {
        repositoryPath: repo,
        mcpServers: known,
        plugins: (await discoverCodexPlugins(this.options.userCodexHome ?? userCodexHome()).catch(() => [])).map(
          (plugin) => plugin.id,
        ),
      },
    )
    const { merged, agentsMd } = await this.prepare(repo, config, previous)
    await write(repo, AGENTS_MD, agentsMd)
    await write(repo, CONFIG, merged.text)
    for (const file of (previous?.files ?? []).filter((entry) => entry.startsWith('.codex/agents/'))) {
      await rm(join(repo, file), { force: true })
    }
    await write(
      repo,
      MANIFEST,
      json({
        schema: 1,
        settings: merged.settings,
        files: (previous?.files ?? []).filter((entry) => !entry.startsWith('.codex/agents/')),
      }),
    )
  }
}

export { InvalidCodexFileError }
