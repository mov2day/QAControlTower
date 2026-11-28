import { fileURLToPath } from 'node:url'
import type { Binding } from '../../../src/types.js'
import { childEnvironment } from '../env.js'
import { compileClaudeCode, type ClaudeAgent } from './compile.js'
import { isAccountConnectorServer } from './connectors.js'
import { modelProblem } from './models.js'
import { RUN_COMMAND_TOOL, TOWER_SERVER } from './tools.js'

/**
 * How one stage is started on the person's `claude` CLI, headless and on their own login. Agents, tools and
 * permission rules come from `compileClaudeCode`, the function that writes `.claude/**`, so a manual session
 * and a Tower run start from the same configuration; this only narrows it (the session sees the stage agent
 * and its delegates; the Executer swaps Bash for the Tower's `run_command`). No setting source is loaded, so
 * the person's own settings, plugins, hooks and alias remaps stay out, except the plugins the binding allows,
 * which are passed one by one with `--plugin-dir`; the login itself is read by `claude`
 * from the person's keychain and config folder, and no credential variable is ever passed.
 */

export const HOOK_SCRIPT = fileURLToPath(new URL('./assets/tower-hook.mjs', import.meta.url))
export const MCP_SCRIPT = fileURLToPath(new URL('./assets/tower-mcp.mjs', import.meta.url))

/** Seconds Claude Code waits for a hook before `onFailure: "block"` refuses the call. */
export const HOOK_TIMEOUT_S = 30

export interface LaunchInput {
  binding: Binding
  agentId: string
  /** The model the orchestrator bound for this stage; the agent's own model when absent. */
  model?: string | null
  /** The Tower's own environment. Only the base allowlist reaches `claude`. */
  baseEnv: NodeJS.ProcessEnv
  /** The session's Tower socket, which hook and MCP processes call. */
  socketPath: string
  sessionId: string
  /** A later prompt in the same session resumes it. */
  resume: boolean
  /** Whether the Execute stage can have a command runner; when false, why not. */
  commandRunner: true | { unavailable: string }
  /** The Node binary that runs the Tower's scripts. */
  node?: string
  /** The person's own MCP servers by name; only those the binding grants are passed to `claude`. */
  mcpServers?: Record<string, unknown>
  /** Folders of the plugins the binding allows; each is loaded whole with `--plugin-dir`. */
  pluginDirs?: string[]
}

export interface LaunchPlan {
  args: string[]
  env: Record<string, string>
  /** Names of the variables left out, never their values. */
  dropped: string[]
  model: string
  executes: boolean
  settings: TowerSettings
  agents: Record<string, CliAgent>
  mcpConfig: { mcpServers: Record<string, unknown> }
}

export interface CliAgent {
  description: string
  prompt: string
  tools: string[]
  disallowedTools?: string[]
  model?: string
  skills?: string[]
  maxTurns?: number
}

interface TowerHook {
  type: 'command'
  command: string
  timeout: number
  onFailure: 'block'
}

export interface TowerSettings {
  permissions: { defaultMode: 'dontAsk'; allow: string[]; deny: string[] }
  hooks: Record<
    'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure',
    { matcher: string; hooks: TowerHook[] }[]
  >
  disableAllHooks: false
}

const bare = (tool: string) => tool.replace(/\(.*\)$/, '')
const isBash = (tool: string) => bare(tool) === 'Bash'
const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

export function isExecuteAgent(binding: Binding, agentId: string): boolean {
  return binding.agents.some((agent) => agent.id === agentId && agent.stage === 'execute')
}

const RUN_COMMAND_NOTE =
  '\n\nRun each command with the run_command tool, passing it as a list of arguments (for example ["npm", "test"]). It runs the command in the Tower\'s sandbox and returns the real exit code; you have no shell.'

function definition(agent: ClaudeAgent, executes: boolean, model?: string): CliAgent {
  const tools = executes ? [...agent.tools.filter((tool) => !isBash(tool)), RUN_COMMAND_TOOL] : agent.tools
  return {
    description: agent.description,
    prompt: executes ? `${agent.prompt}${RUN_COMMAND_NOTE}` : agent.prompt,
    tools,
    ...(agent.disallowedTools.length > 0 ? { disallowedTools: agent.disallowedTools } : {}),
    ...((model ?? agent.model) ? { model: model ?? agent.model } : {}),
    ...(agent.skills.length > 0 ? { skills: agent.skills } : {}),
    ...(agent.maxTurns ? { maxTurns: agent.maxTurns } : {}),
  }
}

export function launchPlan(input: LaunchInput): LaunchPlan | { refused: string } {
  const { binding, agentId } = input
  const config = compileClaudeCode(binding)
  const main = config.agents[agentId]
  if (!main) return { refused: `Agent "${agentId}" is not active in this binding.` }

  const model = input.model ?? main.model ?? null
  const problem = modelProblem(model, `Agent "${agentId}"`)
  if (problem || !model) return { refused: problem ?? '' }

  const delegates = (
    binding.agents.find((agent) => agent.id === agentId)?.authority.delegation.allowedAgents ?? []
  )
    .map((id) => config.agents[id])
    .filter((agent): agent is ClaudeAgent => Boolean(agent))
  for (const delegate of delegates) {
    if (!delegate.model) continue
    const delegateProblem = modelProblem(delegate.model, `Agent "${delegate.id}"`)
    if (delegateProblem) return { refused: delegateProblem }
  }

  const executes = isExecuteAgent(binding, agentId)
  if (executes && input.commandRunner !== true) return { refused: input.commandRunner.unavailable }

  const agents: Record<string, CliAgent> = { [agentId]: definition(main, executes, model) }
  for (const delegate of delegates) agents[delegate.id] = definition(delegate, executes)

  const builtIn = new Set<string>()
  for (const agent of Object.values(agents)) {
    for (const tool of agent.tools) if (!tool.startsWith('mcp__')) builtIn.add(bare(tool))
  }
  const allow = config.settings.permissions.allow.filter((rule) => !(executes && isBash(rule)))
  if (executes) allow.push(RUN_COMMAND_TOOL)

  const node = input.node ?? process.execPath
  const hook = (): TowerHook => ({
    type: 'command',
    command: [node, HOOK_SCRIPT, input.socketPath].map(shellQuote).join(' '),
    timeout: HOOK_TIMEOUT_S,
    onFailure: 'block',
  })
  const settings: TowerSettings = {
    permissions: { defaultMode: 'dontAsk', allow, deny: config.settings.permissions.deny },
    hooks: {
      PreToolUse: [{ matcher: '*', hooks: [hook()] }],
      PostToolUse: [{ matcher: '*', hooks: [hook()] }],
      PostToolUseFailure: [{ matcher: '*', hooks: [hook()] }],
    },
    disableAllHooks: false,
  }

  const { env, dropped } = childEnvironment(input.baseEnv, { set: { DISABLE_AUTOUPDATER: '1' } })
  // Only servers the repository was granted reach the run; --strict-mcp-config hides every other.
  const granted = Object.fromEntries(
    (binding.mcpAccess ?? [])
      .filter((entry) => entry.server !== TOWER_SERVER && input.mcpServers?.[entry.server])
      .map((entry) => [entry.server, input.mcpServers![entry.server]]),
  )
  const mcpConfig = {
    mcpServers: {
      ...granted,
      ...(executes
        ? {
            [TOWER_SERVER]: {
              type: 'stdio',
              command: node,
              args: [MCP_SCRIPT, input.socketPath],
              env: env.PATH ? { PATH: env.PATH } : {},
            },
          }
        : {}),
    },
  }

  const usesConnector = (binding.mcpAccess ?? []).some(
    (entry) => entry.tools.length > 0 && isAccountConnectorServer(entry.server),
  )
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-hook-events',
    ...(input.resume ? ['--resume', input.sessionId] : ['--session-id', input.sessionId]),
    '--setting-sources',
    '',
    '--settings',
    JSON.stringify(settings),
    '--agents',
    JSON.stringify(agents),
    '--agent',
    agentId,
    '--model',
    model,
    '--permission-mode',
    'dontAsk',
    '--tools',
    [...builtIn].sort().join(','),
    // The strict filter hides every server not named here, account connectors included. It is dropped only when the
    // binding grants an account connector (checked 22 November 2026: with it off and no setting source, Claude
    // Code offers the connector's tools); what may run is still the granted tool list and the Tower hook.
    ...(usesConnector ? [] : ['--strict-mcp-config']),
    '--mcp-config',
    JSON.stringify(mcpConfig),
    ...(input.pluginDirs ?? []).flatMap((dir) => ['--plugin-dir', dir]),
  ]
  return { args, env, dropped, model, executes, settings, agents, mcpConfig }
}
