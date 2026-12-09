import { mcpToolKey } from '../../mcp.js'
import type { NeutralCall } from '../decision.js'

/**
 * Claude Code's tool names, translated into the decision core's neutral vocabulary. A tool this table does not
 * know is refused, so a new built-in tool in a later Claude Code version cannot slip past the policy.
 */

/** The Tower's own MCP server, and the one tool Execute runs commands with. */
export const TOWER_SERVER = 'tower'
export const RUN_COMMAND = 'run_command'
export const RUN_COMMAND_TOOL = `mcp__${TOWER_SERVER}__${RUN_COMMAND}`

/** Tools with no authority to decide: they touch nothing outside the session. */
const FREE_TOOLS = new Set(['TodoWrite', 'SubagentHandback'])

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS'])
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
/** `Agent` on 2.1.310, `Task` on older versions (adapters-scoping.md §11.0). */
const DELEGATION_TOOLS = new Set(['Agent', 'Task'])

export type Translation = { kind: 'decide'; call: NeutralCall } | { kind: 'free' } | { kind: 'unknown' }

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

export function toNeutral(toolName: string, input: unknown): Translation {
  const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const decide = (call: NeutralCall): Translation => ({ kind: 'decide', call })
  if (FREE_TOOLS.has(toolName)) return { kind: 'free' }
  if (READ_TOOLS.has(toolName)) {
    return decide({ tool: 'read', target: text(args.file_path) || text(args.path) || '.' })
  }
  if (EDIT_TOOLS.has(toolName)) {
    return decide({ tool: 'edit', target: text(args.file_path) || text(args.notebook_path) })
  }
  if (toolName === 'Bash') return decide({ tool: 'shell', target: text(args.command) })
  if (toolName === 'WebFetch') return decide({ tool: 'fetch', target: text(args.url) })
  if (toolName === 'WebSearch') return decide({ tool: 'search', target: text(args.query) })
  if (DELEGATION_TOOLS.has(toolName)) {
    // No subagent type means Claude Code's general-purpose agent, which no policy allows.
    return decide({ tool: 'delegate', target: text(args.subagent_type) || 'general-purpose' })
  }
  if (toolName === 'Skill') {
    return decide({ tool: 'skill', target: text(args.skill) || text(args.name) || text(args.command) })
  }
  if (toolName === RUN_COMMAND_TOOL) {
    const argv = Array.isArray(args.argv) ? args.argv.filter((part) => typeof part === 'string') : []
    return decide({ tool: 'shell', target: argv.join(' ') })
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName)
  if (mcp) return decide({ tool: 'mcp', target: mcpToolKey(mcp[1], mcp[2]) })
  return { kind: 'unknown' }
}

const CANONICAL: Record<Exclude<NeutralCall['tool'], 'mcp'>, string> = {
  read: 'read',
  edit: 'edit',
  shell: 'bash',
  fetch: 'webfetch',
  search: 'websearch',
  delegate: 'task',
  skill: 'skill',
}

/** The tool name the Tower records a denial under, the same for every runtime. */
export function canonicalTool(call: NeutralCall): string {
  return call.tool === 'mcp' ? call.target : CANONICAL[call.tool]
}
