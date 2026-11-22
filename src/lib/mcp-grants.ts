import type { McpAccess, McpServerInfo, McpToolInfo } from '../types'

/** A tool counts as a write unless its server says it is read-only. */
export const isWrite = (tool: Pick<McpToolInfo, 'readOnly'>) => tool.readOnly !== true

export const emptyEntry = (server: string): McpAccess => ({ server, tools: [], stages: ['research'] })

/** The tools to show for a server: what it lists, plus any granted by hand that it did not list. */
export function toolsOf(server: McpServerInfo, entry: McpAccess): McpToolInfo[] {
  return [
    ...server.tools,
    ...entry.tools
      .filter((tool) => !server.tools.some((item) => item.name === tool.name))
      .map((tool) => ({
        name: tool.name,
        description: 'Added manually.',
        readOnly: tool.write ? false : true,
      })),
  ]
}

export interface GrantState {
  granted: number
  total: number
  /** Granted tools that can change something outside the Tower. */
  writes: number
  /** True when at least one tool is granted and none of them is a write. */
  readOnlyOnly: boolean
}

export function grantState(tools: McpToolInfo[], entry: McpAccess): GrantState {
  const names = new Set(entry.tools.map((tool) => tool.name))
  const granted = tools.filter((tool) => names.has(tool.name))
  const writes = granted.filter(isWrite).length
  return {
    granted: entry.tools.length,
    total: tools.length,
    writes,
    readOnlyOnly: entry.tools.length > 0 && writes === 0 && entry.tools.every((tool) => !tool.write),
  }
}

/** Grants every tool of a server, or only its read-only ones. Stages and tools granted by hand are kept. */
export function grantAll(entry: McpAccess, tools: McpToolInfo[], readOnlyOnly: boolean): McpAccess {
  const wanted = tools.filter((tool) => !readOnlyOnly || !isWrite(tool))
  const have = new Set(entry.tools.map((tool) => tool.name))
  return {
    ...entry,
    tools: [
      ...entry.tools,
      ...wanted
        .filter((tool) => !have.has(tool.name))
        .map((tool) => ({ name: tool.name, write: isWrite(tool) })),
    ],
  }
}

export const revokeAll = (entry: McpAccess): McpAccess => ({ ...entry, tools: [] })

/** Drops every granted write tool. */
export const dropWrites = (entry: McpAccess): McpAccess => ({
  ...entry,
  tools: entry.tools.filter((tool) => !tool.write),
})
