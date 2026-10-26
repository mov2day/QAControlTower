import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Binding, DeployedAgentReport, VerificationReport } from '../../../src/types.js'
import { validateReviewSetup } from '../../policy.js'
import { KNOWN_TOOLS, MIN_CLAUDE_CODE_VERSION, UNCONFIRMED_TOOLS, type ClaudeCodeConfig } from './compile.js'

const run = promisify(execFile)

/** Numeric comparison of dotted versions: negative when `a` is older than `b`. */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/** The installed Claude Code version, or null when it cannot be run or says nothing recognisable. */
export async function claudeCodeVersion(
  cwd: string,
  command = 'claude',
  args: string[] = ['--version'],
): Promise<string | null> {
  try {
    const { stdout } = await run(command, args, { cwd, timeout: 15_000 })
    return /\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? null
  } catch {
    return null
  }
}

const AGENT_ID = /^[a-z][a-z0-9-]{1,63}$/
const CLAUDE_MODEL = /^(inherit|sonnet|opus|haiku|fable|claude-[a-z0-9][a-z0-9.-]*)$/

const bareToolName = (tool: string) => tool.replace(/\(.*\)$/, '')

/**
 * Checks what the Tower compiled. Claude Code has no command that prints what it resolved, so unlike
 * OpenCode this is static: the report says so, and nothing here proves Claude Code agrees.
 */
export function verifyClaudeCode(
  binding: Binding,
  config: ClaudeCodeConfig,
  installed: string | null,
  enforcer: { installed: boolean },
): VerificationReport {
  const global: string[] = []
  const warnings: string[] = []

  if (installed === null) global.push('Claude Code was not found on PATH, or did not report a version.')
  else if (compareVersions(installed, MIN_CLAUDE_CODE_VERSION) < 0) {
    global.push(
      `Claude Code ${installed} is older than ${MIN_CLAUDE_CODE_VERSION}, the oldest version this configuration is known to work on (hooks that fail closed need it).`,
    )
  }
  global.push(...validateReviewSetup(binding))
  global.push(...config.warnings)
  for (const [event, groups] of Object.entries(config.settings.hooks)) {
    for (const group of groups) {
      if (group.hooks.some((hook) => hook.onFailure !== 'block')) {
        global.push(
          `The ${event} hook does not fail closed (onFailure must be "block"), so a crashed hook would let calls through.`,
        )
      }
    }
  }
  if (!enforcer.installed) {
    global.push('The enforcement hook is not installed yet, so this binding cannot run.')
  }

  const unconfirmed = new Set<string>()
  const agents: DeployedAgentReport[] = Object.values(config.agents).map((agent) => {
    const problems: string[] = []
    if (!AGENT_ID.test(agent.id)) {
      problems.push(`${agent.id}: the id must be lowercase letters, digits and hyphens (2-64 characters).`)
    }
    if (agent.tools.length === 0) {
      problems.push(`${agent.id}: the agent would be spawned with zero tools.`)
    }
    for (const tool of agent.tools) {
      const name = bareToolName(tool)
      if (name.startsWith('mcp__')) continue
      if (!KNOWN_TOOLS.has(name)) problems.push(`${agent.id}: unknown tool "${tool}".`)
      else if (UNCONFIRMED_TOOLS.has(name)) unconfirmed.add(name)
    }
    if (agent.model !== undefined && !CLAUDE_MODEL.test(agent.model)) {
      problems.push(
        `${agent.id}: "${agent.model}" is not a Claude model; Claude Code runs Claude models only.`,
      )
    }
    if (agent.id !== config.defaultAgent && agent.tools.some((tool) => bareToolName(tool) === 'Agent')) {
      warnings.push(
        `${agent.id} can use the Agent tool; which agents it may start is decided by the enforcement hook.`,
      )
    }
    return {
      agentId: agent.id,
      tools: Object.fromEntries(agent.tools.map((tool) => [tool, true])),
      rules: [],
      askRules: [],
      problems,
    }
  })
  if (unconfirmed.size > 0) {
    warnings.push(`Tool names not yet confirmed on a live install: ${[...unconfirmed].join(', ')}.`)
  }

  const problems = [...global, ...agents.flatMap((agent) => agent.problems)]
  return {
    ok: problems.length === 0,
    checkedAt: new Date().toISOString(),
    agents,
    problems,
    mode: 'static',
    ...(warnings.length > 0 ? { warnings } : {}),
  }
}
