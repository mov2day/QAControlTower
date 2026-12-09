import { constants } from 'node:fs'
import { access, chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Binding, DeploymentResult } from '../../../src/types.js'
import { sha256 } from '../../hash.js'
import {
  COMPILER_VERSION,
  compilePluginPolicy,
  offlineOf,
  revokedSkillIds,
  signPolicy,
  type PluginPolicy,
} from '../../policy.js'
import { CLAUDE_CODE_LAYOUT } from '../layout.js'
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
import { compileClaudeCode, renderAgentFile, renderCommandFile } from './compile.js'
import { InvalidSettingsError, mergeSettings, planFiles, type ManagedManifest } from './merge.js'
import { claudeCodeVersion, verifyClaudeCode } from './verify.js'

const MANIFEST = '.claude/control-tower/managed.json'
const STAGED = '.claude/control-tower/settings.staged.json'
const SETTINGS = '.claude/settings.json'
const LOCAL_SETTINGS = '.claude/settings.local.json'
const OWNED_GITIGNORE = 'state/\nsecret.json\n'

const assets = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'control-tower')
/** The hook `HOOK_COMMAND` runs, and the decision core it imports, copied verbatim. */
export const HOOK_FILES: ReadonlyArray<readonly [string, string]> = [
  ['.claude/control-tower/hook.mjs', join(assets, 'claude-hook.mjs')],
  ['.claude/control-tower/core.js', join(assets, 'core.js')],
]

async function readJson(path: string): Promise<{ present: boolean; value: unknown }> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return { present: false, value: null }
  }
  try {
    return { present: true, value: JSON.parse(text) }
  } catch {
    throw new InvalidSettingsError(`${path} is not valid JSON, so it was left as it is.`)
  }
}

const write = async (repo: string, relative: string, content: string, mode?: number) => {
  const target = join(repo, relative)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content, mode === undefined ? 'utf8' : { encoding: 'utf8', mode })
  if (mode !== undefined) await chmod(target, mode)
}

/**
 * Writes Claude Code's own files (`.claude/agents`, `settings.json`, `commands`, `skills`) plus the signed
 * policy for the enforcement hook. A person's own files are merged or refused, never replaced, and the
 * result is checked statically: Claude Code cannot print what it resolved.
 */
export class ClaudeCodeMaterializer implements RuntimeMaterializer {
  /**
   * `enforcerInstalled: false` stages the settings instead of making them live: their hooks fail closed, so
   * without the hook file every call would be blocked. The hook ships with the deploy, so this is for tests.
   */
  constructor(
    private readonly options: {
      version?: (cwd: string) => Promise<string | null>
      enforcerInstalled?: boolean
    } = {},
  ) {}

  async deploy(request: DeployRequest): Promise<DeploymentResult> {
    const { binding, skills, towerUrl, pluginSecret, orgDeny } = request
    const repo = resolve(binding.repositoryPath)
    await access(repo, constants.R_OK | constants.W_OK)
    await access(join(repo, '.git'), constants.F_OK)

    const config = compileClaudeCode(binding)
    const previous = (await readJson(join(repo, MANIFEST)).catch(() => ({ present: false, value: null })))
      .value as ManagedManifest | null
    // Everything that can refuse does so before the first byte is written.
    const existing = await readJson(join(repo, SETTINGS))
    const merged = mergeSettings(existing.value, config.settings, previous)
    const agentFiles = Object.values(config.agents).map((agent) => `.claude/agents/${agent.id}.md`)
    const commandFiles = config.commands.map((command) => `.claude/commands/${command.name}.md`)
    const plan = await planFiles(repo, [...agentFiles, ...commandFiles], previous)
    if (plan.refuse.length > 0) {
      throw new Error(
        `Refusing to overwrite files not written by the Control Tower: ${plan.refuse.join(', ')}. Move or rename them, or remove the agent from the pipeline.`,
      )
    }

    // Recorded before anything else is written, so a deploy that fails part-way never leaves files the
    // next deploy would refuse to overwrite.
    const intended = [...agentFiles, ...commandFiles]
    await write(
      repo,
      MANIFEST,
      `${JSON.stringify(
        {
          schema: 1,
          settings: previous?.settings ?? { allow: [], deny: [], hookCommands: [], agent: null },
          files: [...new Set([...(previous?.files ?? []), ...intended])],
        } satisfies ManagedManifest,
        null,
        2,
      )}\n`,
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
    await put(
      '.claude/control-tower/policy.json',
      `${JSON.stringify(signPolicy(policy, pluginSecret, offlineOf(binding)), null, 2)}\n`,
    )
    await put('.claude/control-tower/secret.json', `${JSON.stringify({ secret: pluginSecret })}\n`, 0o600)
    await put('.claude/control-tower/.gitignore', OWNED_GITIGNORE)
    const live = this.options.enforcerInstalled !== false
    if (live) {
      for (const [target, source] of HOOK_FILES) await put(target, await readFile(source, 'utf8'))
    }
    for (const agent of Object.values(config.agents)) {
      await put(`.claude/agents/${agent.id}.md`, renderAgentFile(agent))
    }
    for (const command of config.commands) {
      await put(`.claude/commands/${command.name}.md`, renderCommandFile(command))
    }

    const revoked = revokedSkillIds(binding)
    const selected = new Set(
      binding.agents.flatMap((agent) => agent.skills).filter((id) => !revoked.includes(id)),
    )
    const chosen = skills.filter((skill) => selected.has(skill.id))
    const installed = await installSkillsAt(repo, CLAUDE_CODE_LAYOUT, chosen)
    files.push(...installed)
    const unmounted = await unmountSkillsAt(repo, CLAUDE_CODE_LAYOUT, revoked)

    // Agent and command files of agents that left the pipeline go; a person's own files never do.
    for (const stale of (previous?.files ?? []).filter(
      (file) => !intended.includes(file) && /^\.claude\/(agents|commands)\//.test(file),
    )) {
      await rm(join(repo, stale), { force: true })
    }

    // Settings go last: a failure earlier leaves no half-installed hook configuration behind.
    const notes = [...merged.warnings]
    if (live) {
      await put(SETTINGS, `${JSON.stringify(merged.settings, null, 2)}\n`)
      await rm(join(repo, STAGED), { force: true })
    } else {
      await put(STAGED, `${JSON.stringify(config.settings, null, 2)}\n`)
      notes.push(
        'The settings are staged, not active: .claude/settings.json was not changed, because its hooks fail closed and the enforcement hook is not installed yet.',
      )
    }
    const manifest: ManagedManifest = {
      schema: 1,
      settings: live
        ? merged.manifest
        : (previous?.settings ?? { allow: [], deny: [], hookCommands: [], agent: null }),
      files: [...intended, ...installed],
    }
    await put(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`)

    const installedVersion = await (this.options.version ?? claudeCodeVersion)(repo)
    // A person's own local settings are theirs to change, so a switch that turns the hooks off is reported.
    const local = await readJson(join(repo, LOCAL_SETTINGS)).catch(() => ({ present: true, value: null }))
    const hooksOff =
      local.value !== null &&
      typeof local.value === 'object' &&
      (local.value as Record<string, unknown>).disableAllHooks === true
    const verification = verifyClaudeCode(binding, config, installedVersion, { installed: live, hooksOff })
    if (notes.length > 0) verification.warnings = [...(verification.warnings ?? []), ...notes]
    return {
      repositoryPath: repo,
      policyVersion: binding.policyVersion,
      files,
      unmounted,
      compilerVersion: COMPILER_VERSION,
      deployedAt: new Date().toISOString(),
      skills: chosen.map((skill) => ({ id: skill.id, hash: skill.hash })),
      instructions: binding.agents.map((agent) => ({ agentId: agent.id, hash: sha256(agent.prompt) })),
      verification,
    }
  }

  readPolicy(repositoryPath: string): Promise<PluginPolicy | null> {
    return readPolicyAt(policyPathOf(repositoryPath, CLAUDE_CODE_LAYOUT))
  }

  renewPolicy(
    binding: Binding,
    secret: string,
    orgDeny: { reason: string; at: string } | null,
    now?: Date,
    force?: boolean,
  ): Promise<RenewResult> {
    return renewPolicyAt(
      policyPathOf(binding.repositoryPath, CLAUDE_CODE_LAYOUT),
      binding,
      secret,
      orgDeny,
      now,
      force,
    )
  }

  revoke(binding: Binding, towerUrl: string, secret: string): Promise<void> {
    return revokePolicyAt(policyPathOf(binding.repositoryPath, CLAUDE_CODE_LAYOUT), binding, towerUrl, secret)
  }
}
