import type { AgentDefinition, McpSdkServerConfigWithInstance, Options } from '@anthropic-ai/claude-agent-sdk'
import type { Binding } from '../../../src/types.js'
import { childEnvironment } from '../env.js'
import { compileClaudeCode, type ClaudeAgent } from './compile.js'
import { modelProblem } from './models.js'
import { RUN_COMMAND_TOOL, TOWER_SERVER } from './tools.js'

/**
 * Turns a binding and one stage into Agent SDK options. The agents, tools and permission rules come from
 * `compileClaudeCode`, the function that also writes `.claude/**`, so a manual session and a Tower run start
 * from the same configuration. This only narrows it: the session sees the stage agent and its delegates, and
 * the Executer swaps Bash for the Tower's `run_command`.
 */

export const CLIENT_APP = 'qa-control-tower'

export interface StageInput {
  binding: Binding
  agentId: string
  /** The model the orchestrator bound for this stage; the agent's own model when absent. */
  model?: string | null
  root: string
  /** The Tower's own environment. Only allowlisted variables reach the runtime. */
  baseEnv: NodeJS.ProcessEnv
  /** A folder the Tower owns, so the person's `~/.claude` (settings, plugins, login) is never read. */
  configDir: string
  hooks: Options['hooks']
  /** The Tower's command server, present when a sandboxed executor is available. */
  commandServer: McpSdkServerConfigWithInstance | null
  /** Why there is no command server, said when Execute needs one. */
  commandUnavailable?: string
}

export type StageOptions =
  { options: Options; model: string; executes: boolean; dropped: string[] } | { refused: string }

const bare = (tool: string) => tool.replace(/\(.*\)$/, '')
const isBash = (tool: string) => bare(tool) === 'Bash'

export function isExecuteAgent(binding: Binding, agentId: string): boolean {
  return binding.agents.some((agent) => agent.id === agentId && agent.stage === 'execute')
}

const RUN_COMMAND_NOTE =
  '\n\nRun each command with the run_command tool, passing it as a list of arguments (for example ["npm", "test"]). It runs the command in the Tower\'s sandbox and returns the real exit code; you have no shell.'

function definition(agent: ClaudeAgent, executes: boolean, model?: string): AgentDefinition {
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

export function stageOptions(input: StageInput): StageOptions {
  const { binding, agentId, root } = input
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
  if (executes && !input.commandServer) {
    return {
      refused: input.commandUnavailable ?? 'Execute needs a sandboxed executor, and none is available.',
    }
  }

  if (!input.baseEnv.ANTHROPIC_API_KEY) {
    return {
      refused:
        "Tower-driven Claude Code runs need ANTHROPIC_API_KEY in the Tower's environment. A person's Claude login is never used for them.",
    }
  }
  const { env, dropped } = childEnvironment(input.baseEnv, {
    allow: ['ANTHROPIC_API_KEY'],
    set: {
      CLAUDE_CONFIG_DIR: input.configDir,
      CLAUDE_AGENT_SDK_CLIENT_APP: CLIENT_APP,
      DISABLE_AUTOUPDATER: '1',
    },
  })

  const agents: Record<string, AgentDefinition> = { [agentId]: definition(main, executes, model) }
  for (const delegate of delegates) agents[delegate.id] = definition(delegate, executes)

  const builtIn = new Set<string>()
  for (const agent of Object.values(agents)) {
    for (const tool of agent.tools ?? []) if (!tool.startsWith('mcp__')) builtIn.add(bare(tool))
  }
  const allowedTools = config.settings.permissions.allow.filter((rule) => !(executes && isBash(rule)))
  if (executes) allowedTools.push(RUN_COMMAND_TOOL)

  const options: Options = {
    cwd: root,
    agent: agentId,
    agents,
    model,
    tools: [...builtIn].sort(),
    allowedTools,
    settings: { permissions: { deny: config.settings.permissions.deny } },
    permissionMode: 'dontAsk',
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: executes && input.commandServer ? { [TOWER_SERVER]: input.commandServer } : {},
    env,
    hooks: input.hooks,
  }
  return { options, model, executes, dropped }
}
