import { constants } from 'node:fs'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  Binding,
  DeployedAgentReport,
  DeploymentResult,
  ResolvedRule,
  SkillRef,
  VerificationReport,
} from '../src/types.js'
import {
  COMPILER_VERSION,
  compilePluginPolicy,
  offlineOf,
  signPolicy,
  type PluginPolicy,
  mcpToolKeys,
  revokedSkillIds,
  validateReviewSetup,
} from './policy.js'
import { compileConfig, findEffectiveAskRules, validateCompiledConfig } from './runtime/opencode-compile.js'
import { sha256 } from './hash.js'
import { OPENCODE_LAYOUT } from './runtime/layout.js'
import {
  installSkillsAt,
  policyPathOf,
  readPolicyAt,
  renewPolicyAt,
  revokePolicyAt,
  unmountSkillsAt,
  type RenewResult,
} from './runtime/policy-file.js'
import { extractJson, runOpenCode } from './opencode-cli.js'

const here = dirname(fileURLToPath(import.meta.url))
/** Deployed paths mirror the asset tree so the plugin's relative import resolves in both. */
const PLUGIN_FILES = [
  ['plugins/control-tower.js', join(here, 'assets', 'plugins', 'control-tower.js')],
  ['control-tower/core.js', join(here, 'assets', 'control-tower', 'core.js')],
] as const

/** Human gates for manual sessions; the plugin replaces the text, so only the name matters. */
const GENERATED_FILES: Record<string, string> = {
  'command/approve.md':
    '---\ndescription: Approve a governed pipeline stage (human gate). Usage: /approve <stage>\n---\nApprove stage $ARGUMENTS\n',
  'command/reject.md':
    '---\ndescription: Reject a governed pipeline stage and stop. Usage: /reject <stage>\n---\nReject stage $ARGUMENTS\n',
  'command/scope.md':
    '---\ndescription: Set how much of the pipeline this request needs. Usage: /scope analysis | plan | change\n---\nSet scope $ARGUMENTS\n',
  'control-tower/.gitignore': 'state/\nsecret.json\n',
}

/** OpenCode skips a plugin that throws on load and only logs it, so read the log back. */
export function pluginLoadProblems(log: string): string[] {
  return log
    .split(/\r?\n/)
    .filter((line) => /failed to load plugin/i.test(line) && /control-tower/i.test(line))
    .map((line) => {
      const error = /error="([^"]*)"/.exec(line)?.[1] ?? line.trim()
      return `The Control Tower plugin failed to load, so its enforcement is inactive: ${error}`
    })
}

interface DebugAgent {
  name: string
  permission: ResolvedRule[]
  tools: Record<string, boolean>
}

/**
 * Reads back what OpenCode actually resolved, rather than trusting what we wrote.
 *
 * A rule that resolves to "ask" is treated as a failure: the Tower runs sessions
 * headless, so an ask would block the pipeline indefinitely with no way to answer.
 */
async function verifyAgent(
  repositoryPath: string,
  agentId: string,
  checkPlugin: boolean,
): Promise<DeployedAgentReport> {
  const args = checkPlugin ? ['debug', 'agent', agentId, '--print-logs'] : ['debug', 'agent', agentId]
  const result = await runOpenCode(args, repositoryPath)
  const pluginProblems = checkPlugin ? pluginLoadProblems(result.stderr) : []
  const parsed = extractJson<DebugAgent>(result.stdout)
  if (!parsed) {
    return {
      agentId,
      tools: {},
      rules: [],
      askRules: [],
      problems: [
        ...pluginProblems,
        `Could not read resolved config for "${agentId}": ${(result.stderr || result.stdout).slice(-800)}`,
      ],
    }
  }
  const rules = parsed.permission ?? []
  const askRules = findEffectiveAskRules(rules)
  const problems = [
    ...pluginProblems,
    ...askRules.map(
      (rule) => `"${rule.permission}" on "${rule.pattern}" resolves to ask and would stall a headless run.`,
    ),
  ]
  return { agentId, tools: parsed.tools ?? {}, rules, askRules, problems }
}

async function verify(binding: Binding, agentIds: string[]): Promise<VerificationReport> {
  const agents: DeployedAgentReport[] = []
  for (const [index, id] of agentIds.entries()) {
    agents.push(await verifyAgent(binding.repositoryPath, id, index === 0))
  }
  const problems = agents.flatMap((agent) => agent.problems)
  return {
    ok: problems.length === 0,
    checkedAt: new Date().toISOString(),
    agents,
    problems,
  }
}

const installSkills = (repositoryPath: string, skills: SkillRef[]) =>
  installSkillsAt(repositoryPath, OPENCODE_LAYOUT, skills)

const unmountRevokedSkills = (repositoryPath: string, revoked: string[]) =>
  unmountSkillsAt(repositoryPath, OPENCODE_LAYOUT, revoked)

export async function deployBinding(
  binding: Binding,
  skills: SkillRef[],
  towerUrl: string,
  pluginSecret: string,
  orgDeny: { reason: string; at: string } | null = null,
): Promise<DeploymentResult> {
  const repositoryPath = resolve(binding.repositoryPath)
  await access(repositoryPath, constants.R_OK | constants.W_OK)
  await access(join(repositoryPath, '.git'), constants.F_OK)

  const config = compileConfig(binding)
  const problems = [...validateCompiledConfig(config, mcpToolKeys(binding)), ...validateReviewSetup(binding)]
  if (problems.length > 0) {
    throw new Error(`Refusing to deploy an unsafe policy:\n- ${problems.join('\n- ')}`)
  }

  const openCodeDir = join(repositoryPath, '.opencode')
  await mkdir(join(openCodeDir, 'plugins'), { recursive: true })

  const files: string[] = []

  await writeFile(join(openCodeDir, 'opencode.json'), `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  files.push('.opencode/opencode.json')

  await writeFile(
    join(openCodeDir, 'control-tower.policy.json'),
    `${JSON.stringify(signPolicy({ ...compilePluginPolicy(binding, towerUrl), ...(orgDeny ? { orgDeny } : {}) }, pluginSecret, offlineOf(binding)), null, 2)}\n`,
    'utf8',
  )
  files.push('.opencode/control-tower.policy.json')

  // Signs the plugin's callbacks. Git-ignored, and denied to every agent's read tools.
  await mkdir(join(openCodeDir, 'control-tower'), { recursive: true })
  await writeFile(
    join(openCodeDir, 'control-tower', 'secret.json'),
    `${JSON.stringify({ secret: pluginSecret })}\n`,
    { encoding: 'utf8', mode: 0o600 },
  )
  files.push('.opencode/control-tower/secret.json')

  for (const [target, source] of PLUGIN_FILES) {
    await mkdir(dirname(join(openCodeDir, target)), { recursive: true })
    await writeFile(join(openCodeDir, target), await readFile(source, 'utf8'), 'utf8')
    files.push(`.opencode/${target}`)
  }
  for (const [target, content] of Object.entries(GENERATED_FILES)) {
    await mkdir(dirname(join(openCodeDir, target)), { recursive: true })
    await writeFile(join(openCodeDir, target), content, 'utf8')
    files.push(`.opencode/${target}`)
  }

  const revoked = revokedSkillIds(binding)
  const selected = new Set(
    binding.agents.flatMap((agent) => agent.skills).filter((id) => !revoked.includes(id)),
  )
  files.push(
    ...(await installSkills(
      repositoryPath,
      skills.filter((s) => selected.has(s.id)),
    )),
  )
  const unmounted = await unmountRevokedSkills(repositoryPath, revoked)

  const agentIds = Object.keys(config.agent)
  return {
    repositoryPath,
    policyVersion: binding.policyVersion,
    files,
    unmounted,
    compilerVersion: COMPILER_VERSION,
    deployedAt: new Date().toISOString(),
    skills: skills.filter((s) => selected.has(s.id)).map((s) => ({ id: s.id, hash: s.hash })),
    instructions: binding.agents.map((agent) => ({ agentId: agent.id, hash: sha256(agent.prompt) })),
    verification: await verify(binding, agentIds),
  }
}

const policyPath = (repositoryPath: string) => policyPathOf(repositoryPath, OPENCODE_LAYOUT)

export const readPolicyFile = (repositoryPath: string): Promise<PluginPolicy | null> =>
  readPolicyAt(policyPath(repositoryPath))

/** Flips the in-repo policy to revoked so the plugin denies at the next tool call. */
export const revokeInRepo = (binding: Binding, towerUrl: string, secret: string): Promise<void> =>
  revokePolicyAt(policyPath(binding.repositoryPath), binding, towerUrl, secret)

export type { RenewResult }

export const renewPolicy = (
  binding: Binding,
  secret: string,
  orgDeny: { reason: string; at: string } | null,
  now = new Date(),
  force = false,
): Promise<RenewResult> =>
  renewPolicyAt(policyPath(binding.repositoryPath), binding, secret, orgDeny, now, force)
