import type { AgentConfig, Binding } from '../../../src/types.js'
import {
  BUILT_IN_AGENTS,
  HARD_DENY_EDIT,
  HARD_DENY_READ,
  ORCHESTRATOR_ID,
  REVIEWER_ID,
} from '../../catalog.js'
import { activeAgentIds, effectiveBinding } from '../../policy.js'
import { editToml, type TomlTable, type TomlValue } from './toml.js'

/**
 * Compiles a binding into Codex's own in-repository configuration for manual sessions: a person opening the
 * repository in the Codex CLI, app or IDE. Pure.
 *
 * A Codex session has one sandbox, so this is one policy for the whole session: the union of what the active
 * agents may do, with every hard denial applied. Per-stage authority and the gates between stages need a
 * Tower-driven run (phase 3c) or hooks (phase 7). Codex ignores all of this until the person trusts the
 * project (adapters-scoping.md §14.5); the readback says so.
 */

/** The permission profile the Tower defines and makes the default. */
export const CODEX_PROFILE = 'control_tower'

/** Where the Tower's secret lives in a Codex repository; it is denied like any other secret. */
export const CODEX_SECRET_FILE = '.codex/control-tower/secret.json'

export interface CodexSetting {
  path: string[]
  value: TomlValue
}

export interface CodexAgentFile {
  id: string
  /** Relative to the repository. */
  file: string
  content: string
}

export interface CodexConfig {
  /** Every key the Tower owns in `.codex/config.toml`, in the order a fresh file lists them. */
  settings: CodexSetting[]
  agents: CodexAgentFile[]
  /** The Tower's section of `AGENTS.md`, without the markers. */
  agentsMd: string
  /** Things the compiler could not express; publishing reports each one. */
  warnings: string[]
}

export interface CodexCompileOptions {
  /** Absolute repository path: Codex permission entries are absolute. */
  repositoryPath: string
  /** MCP servers Codex already knows from the person's own configuration; all are switched off unless granted. */
  mcpServers?: string[]
  /**
   * Definitions of granted servers Codex does not know (the person's own, from `~/.codex`). Each is written to the
   * repository's config with its granted tools; one that is no longer granted is simply not written.
   */
  mcpDefinitions?: Record<string, TomlTable>
  /**
   * Ids (`name@marketplace`) of every plugin in the person's own Codex configuration. Each one the binding does not
   * grant is switched off for the repository, so a plugin the Tower never enabled (for example computer-use or a
   * browser) cannot be used by the session or its sub-agents.
   */
  plugins?: string[]
}

/** `openai/gpt-5.4` and `gpt-5.4` are Codex models; `anthropic/…` is not. */
export function codexModel(model: string | null | undefined): {
  model: string | null
  warning: string | null
} {
  if (!model) return { model: null, warning: null }
  const slash = model.indexOf('/')
  if (slash < 0) return { model, warning: null }
  if (model.slice(0, slash) === 'openai') return { model: model.slice(slash + 1), warning: null }
  return {
    model: null,
    warning: `"${model}" is not a Codex model (Codex runs OpenAI models), so the session keeps Codex's own default.`,
  }
}

/**
 * A repository-relative glob as an absolute Codex filesystem entry. Codex matches `*` and `**` (P1 and the 3d
 * probe); a whole folder is named by its path.
 */
export function absoluteEntry(repositoryPath: string, pattern: string): string {
  const root = repositoryPath.replace(/\/+$/, '')
  if (pattern.startsWith('**/') && pattern.endsWith('/**')) return `${root}/${pattern}`
  if (pattern.endsWith('/**')) return `${root}/${pattern.slice(0, -3)}`
  return `${root}/${pattern}`
}

const allows = (policy: { default: string; allow: string[] }) =>
  policy.default === 'allow' || policy.allow.length > 0
const unique = (items: string[]) => [...new Set(items)]

/** An agent's instructions as Codex gets them: its agent file, and the stage thread of a Tower-driven run. */
export const codexInstructions = (agent: AgentConfig): string => {
  const prompt = agent.prompt.trimEnd()
  // Codex reads files through its shell and edits through apply_patch, so "you cannot run shell commands" made
  // the stage conclude it had no way to read the plan or the repository (20 November).
  if (!/cannot run shell commands/i.test(prompt)) return prompt
  return `${prompt}\n\nCodex note: the ban on shell commands above means no writing and no running tests or other programs. Reading and searching files with the sandboxed shell is allowed and is how Codex reads the repository. Make every change with apply_patch.`
}

/**
 * The instructions of one active agent, as `compileCodex` writes them to `.codex/agents/<id>.toml`; null when
 * the binding is revoked or the agent is not active in it. Codex agents get no reader note: quarantined
 * readers are not delegated to in Codex (MCP tools run in the session itself).
 */
export function codexAgentInstructions(source: Binding, agentId: string): string | null {
  const binding = effectiveBinding(source)
  if (binding.status === 'revoked' || !activeAgentIds(binding).has(agentId)) return null
  const agent = binding.agents.find((entry) => entry.id === agentId)
  return agent ? codexInstructions(agent) : null
}

function agentFile(agent: AgentConfig, model: string | null): string {
  const lines = ['# Written by the Control Tower; republishing replaces it.']
  if (model) lines.push(`model = ${JSON.stringify(model)}`)
  if (!allows(agent.authority.edit)) lines.push('sandbox_mode = "read-only"')
  return editToml(`${lines.join('\n')}\n`, {
    set: [{ path: ['developer_instructions'], value: codexInstructions(agent) }],
    remove: [],
  })
}

function agentsSection(binding: Binding, active: AgentConfig[], revoked: boolean): string {
  if (revoked) {
    return [
      '## Control Tower',
      '',
      'This repository is governed by the Control Tower and its binding is **revoked**. Do not change any file.',
      'Codex runs it read-only until the binding is reinstated and published again.',
    ].join('\n')
  }
  const byId = new Map(active.map((agent) => [agent.id, agent]))
  const coordinator = byId.get(ORCHESTRATOR_ID)
  const defaultPrompt = BUILT_IN_AGENTS.find((agent) => agent.id === ORCHESTRATOR_ID)?.prompt
  const customPrompt =
    coordinator?.prompt.trim() && coordinator.prompt !== defaultPrompt
      ? coordinator.prompt.trim().replace(/<!--\s*control-tower:/gi, '&lt;!-- control-tower:')
      : null
  const stages = binding.pipeline
    .filter((gate) => gate.enabled && byId.has(gate.agentId))
    .map((gate, index) => {
      const agent = byId.get(gate.agentId)!
      const review = gate.review === 'blocking' ? '; a person approves it before the next stage' : ''
      const autoReview =
        gate.autoReview !== false && byId.has(REVIEWER_ID)
          ? `; request review from agent_type \`${REVIEWER_ID}\``
          : ''
      return `${index + 1}. **${gate.stage}** (agent_type \`${agent.id}\`, ${agent.name}): ${agent.description}${autoReview}${review}`
    })
  return [
    '## Control Tower',
    '',
    'You are the coordinator for this repository. For repository work, delegate each needed stage in order to',
    'its named agent using spawn_agent with the specified agent_type. Wait for each agent before continuing;',
    'use its result to answer the person. Do not perform a delegated stage yourself. If delegation is unavailable,',
    'explain that the person can run the pipeline from the Tower.',
    'For analysis use the enabled research stage; for a plan use enabled research and plan stages; for a change',
    'use all enabled stages. Ask the person for approval at the listed blocking gates before continuing.',
    'Route by what the request needs, never by which tool happens to be available: reading a URL, web page or',
    'outside source goes to the research agent; installing dependencies or preparing the repository goes to the',
    'setup agent, but only after the person replies yes to the exact commands you list, and then you resume the',
    'original request at the stage that was waiting; running tests goes to the executer; writing or changing',
    'tests or code uses every enabled stage.',
    'Do not browse, fetch, search the web or use any browser, computer-control or plugin tool yourself, even if',
    'one is present in this session. If no agent can do what was asked, say so and stop instead of improvising.',
    'The Codex-specific routing and limits above and below take precedence over incompatible coordinator text.',
    'Manual Codex sessions do not receive the plugin-generated [Control Tower] status lines used by other runtimes.',
    ...(customPrompt ? ['', '### Additional coordinator instructions', '', customPrompt] : []),
    '',
    ...stages,
    '',
    'When the project is trusted and the `control_tower` profile is active, the Tower configures a single session',
    'sandbox with writes limited to granted folders, network off, and protected paths. A different profile',
    'or untrusted project can change what applies. These routing instructions, stage order,',
    'reviews and individual agent permissions',
    'are not enforced in a manual Codex session; agents share the session sandbox. Run the pipeline from the Tower',
    'when governed stage routing and reviews are required.',
  ].join('\n')
}

export function compileCodex(source: Binding, options: CodexCompileOptions): CodexConfig {
  const binding = effectiveBinding(source)
  const revoked = binding.status === 'revoked'
  const ids = activeAgentIds(binding)
  const active = binding.agents.filter((agent) => ids.has(agent.id))
  const warnings: string[] = []
  if (!revoked) {
    warnings.push(
      'Codex manual routing follows repository instructions and is not enforced; agents share the session sandbox. Run from the Tower for governed stage routing and reviews.',
    )
  }
  const repo = options.repositoryPath

  const orchestrator = active.find((agent) => agent.id === ORCHESTRATOR_ID)
  const builtInCoordinator = BUILT_IN_AGENTS.find((agent) => agent.id === ORCHESTRATOR_ID)
  if (
    !revoked &&
    orchestrator?.prompt &&
    orchestrator.prompt !== builtInCoordinator?.prompt &&
    /\[Control Tower\]|\btask tool\b/i.test(orchestrator.prompt)
  ) {
    warnings.push(
      'The customized coordinator prompt refers to another runtime’s plugin or task tool; manual Codex sessions do not provide those signals or tools. Review the instructions for Codex.',
    )
  }
  if (!revoked && active.some((agent) => agent.authority.webfetch.default !== 'deny' || agent.authority.webfetch.allow.length > 0)) {
    warnings.push(
      'Manual Codex sessions have no governed web access (web search is off and the network is closed), so a request to read a URL is declined rather than routed to a web reader. Run it from the Tower or grant a fetch connector.',
    )
  }
  const session = codexModel(orchestrator?.model ?? binding.defaultModel)
  if (session.warning) warnings.push(session.warning)
  const writers = revoked ? [] : active.filter((agent) => allows(agent.authority.edit))
  const repoRoot = repo.replace(/\/+$/, '')
  const requestedRoots = unique(writers.flatMap(({ authority: { edit } }) => {
    if (edit.default === 'allow') return [repoRoot]
    return edit.allow.flatMap((pattern) => {
      // A concrete subtree has the same meaning in both policies. A file glob or
      // exact filename cannot safely be widened to its containing directory.
      const folder = pattern.endsWith('/**') ? pattern.slice(0, -3) : ''
      if (folder && folder.split('/').every((part) => /^[a-zA-Z0-9_. -]+$/.test(part) && part !== '.' && part !== '..')) {
        return [absoluteEntry(repo, pattern)]
      }
      warnings.push(`Manual Codex cannot grant the edit pattern "${pattern}" as a writable directory. Run from the Tower for per-file approval.`)
      return []
    })
  }))

  const baseline = binding.baseline
  const deny = unique(
    [...HARD_DENY_READ, CODEX_SECRET_FILE, `**/${CODEX_SECRET_FILE}`, ...(baseline?.denyRead ?? []), ...active.flatMap((agent) => agent.authority.read.deny)].map(
      (pattern) => absoluteEntry(repo, pattern),
    ),
  )
  const denied = new Set(deny)
  // Codex 0.165 accepts a glob only for `deny`; `read` takes an exact path or a trailing `/**`.
  const editPatterns = [...HARD_DENY_EDIT, '.codex/**', 'AGENTS.md', ...(baseline?.denyEdit ?? []), ...writers.flatMap((agent) => agent.authority.edit.deny)]
  const nested = editPatterns.filter((pattern) => /[?*]/.test(pattern.replace(/\/\*\*$/, '')))
  // Codex only accepts these globs as deny entries. Deny access rather than
  // silently dropping the edit prohibition from the shared session sandbox.
  for (const pattern of unique(nested)) denied.add(absoluteEntry(repo, pattern.replaceAll('?', '*')))
  const readOnly = unique(
    editPatterns
      .filter((pattern) => !nested.includes(pattern))
      .map((pattern) => absoluteEntry(repo, pattern)),
  ).filter((entry) => !denied.has(entry))

  // A more specific write entry could otherwise reopen a protected parent.
  const protectedPaths = [...denied, ...readOnly]
  const writableRoots = requestedRoots.filter((root) =>
    !protectedPaths.some((path) => root === path || root.startsWith(path + '/')),
  )

  const settings: CodexSetting[] = []
  const set = (path: string[], value: TomlValue) => settings.push({ path, value })
  if (session.model) set(['model'], session.model)
  set(['approval_policy'], 'never')
  set(['sandbox_mode'], 'read-only')
  set(['web_search'], 'disabled')
  set(['default_permissions'], CODEX_PROFILE)
  set(['features', 'multi_agent'], !revoked && Boolean(orchestrator?.authority.delegation.enabled))
  set(['sandbox_workspace_write', 'network_access'], false)
  set(['sandbox_workspace_write', 'writable_roots'], writableRoots)
  set(['permissions', CODEX_PROFILE, 'extends'], ':read-only')
  for (const entry of writableRoots) set(['permissions', CODEX_PROFILE, 'filesystem', entry], 'write')
  for (const entry of denied) set(['permissions', CODEX_PROFILE, 'filesystem', entry], 'deny')
  for (const entry of readOnly) set(['permissions', CODEX_PROFILE, 'filesystem', entry], 'read')

  const grantedPlugins = new Set(revoked ? [] : (binding.pluginAccess ?? []).map((entry) => entry.id))
  const switchedOff = unique(options.plugins ?? []).filter((id) => !grantedPlugins.has(id)).sort()
  for (const id of switchedOff) set(['plugins', id, 'enabled'], false)
  if (switchedOff.length > 0) {
    warnings.push(
      `Plugins not granted in the Tower are switched off for this repository: ${switchedOff.join(', ')}. ` +
        'Hooks or `notify` commands in the person’s own Codex configuration and plugins installed after publishing are not covered; republish after installing a plugin.',
    )
  }

  const granted = new Map(
    (binding.mcpAccess ?? []).map((entry) => [entry.server, entry.tools.map((tool) => tool.name)]),
  )
  for (const server of unique(options.mcpServers ?? []).sort()) {
    const tools = revoked ? undefined : granted.get(server)
    if (tools) set(['mcp_servers', server, 'enabled_tools'], tools)
    else set(['mcp_servers', server, 'enabled'], false)
  }
  for (const [server, tools] of granted) {
    const known = (options.mcpServers ?? []).includes(server)
    const definition = options.mcpDefinitions?.[server]
    if (!known && definition && !revoked) {
      for (const [key, value] of Object.entries(definition)) set(['mcp_servers', server, key], value)
      set(['mcp_servers', server, 'enabled_tools'], tools)
      continue
    }
    if (!known) {
      warnings.push(
        `The MCP server "${server}" is granted but Codex does not know it, so nothing was enabled for it.`,
      )
    }
  }
  if (granted.size > 0) {
    warnings.push(
      'In a Codex session granted MCP tools run in the session itself, not in a quarantined reader.',
    )
  }

  const agents: CodexAgentFile[] = []
  if (!revoked) {
    for (const agent of active) {
      const model = codexModel(agent.model ?? binding.defaultModel)
      if (model.warning && agent.model) warnings.push(`${agent.id}: ${model.warning}`)
      const file = `.codex/agents/${agent.id}.toml`
      agents.push({ id: agent.id, file, content: agentFile(agent, model.model) })
      set(['agents', agent.id, 'description'], agent.description)
      set(['agents', agent.id, 'config_file'], `agents/${agent.id}.toml`)
    }
  }

  return { settings, agents, agentsMd: agentsSection(binding, active, revoked), warnings }
}

export const CODEX_CONFIG_HEADER =
  '# Keys listed in .codex/control-tower/managed.json are set by the Control Tower and restored on every\n# publish. Everything else here is yours.\n'

/** `.codex/config.toml` as written into a repository that had none. */
export const renderCodexConfig = (settings: CodexSetting[]): string =>
  editToml(CODEX_CONFIG_HEADER, { set: settings, remove: [] })
