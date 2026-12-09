import { execFile } from 'node:child_process'
import type { ConnectorInfo, McpToolInfo } from '../../../src/types.js'

/**
 * One line of `claude mcp list`: `<name>: <address> - <status>`. Names may contain spaces and a colon
 * (`claude.ai Atlassian MCP`, `plugin:design:figma`), so the address is found as the part before ` - `.
 */
export function parseClaudeMcpList(text: string): ConnectorInfo[] {
  const found: ConnectorInfo[] = []
  for (const line of text.split('\n')) {
    const match = /^(.+?): (\S.*?) - (.+)$/.exec(line.trim())
    if (!match) continue
    const [, name, address, status] = match
    const account = name.startsWith('claude.ai ')
    const plugin = name.startsWith('plugin:')
    found.push({
      id: name,
      name: account ? name.slice('claude.ai '.length) : name,
      description: address,
      runtime: 'claude-code',
      source: account ? 'account' : plugin ? 'plugin' : 'user',
      status: status.replace(/^[^\w]+/, '').trim(),
      reachesRuns: false,
      note: account
        ? 'A connector on your claude.ai account. Tower runs start Claude Code with only the MCP servers the repository grants, and an account connector cannot be passed that way.'
        : plugin
          ? 'Comes from a plugin: allow the plugin, and grant its server in the MCP list.'
          : 'Grant it from the MCP list.',
    })
  }
  return found
}

/** Claude Code names an account connector's tools `mcp__claude_ai_<Name>__<tool>`; this is that middle part. */
export const connectorServerName = (id: string) => id.replace(/[^A-Za-z0-9_]/g, '_')
export const isAccountConnectorServer = (server: string) => server.startsWith('claude_ai_')

/** The tool names of one connector found in free text: `mcp__<server>__<tool>`. */
export function parseConnectorTools(text: string, server: string): McpToolInfo[] {
  const names = new Set<string>()
  for (const match of text.matchAll(new RegExp(`mcp__${server}__([A-Za-z0-9_.-]+)`, 'g'))) names.add(match[1])
  return [...names].sort().map((name) => ({ name, description: '', readOnly: null }))
}

/**
 * Asks Claude Code which tools one account connector offers. The connector's tools cannot be listed any other way
 * (they are fetched from the account, not a file or a command), so this makes one short, tool-only model call on the
 * person's own login, only when they ask for it. Nothing is called on the connector itself.
 */
export function listClaudeConnectorTools(
  repositoryPath: string,
  server: string,
  label: string,
  command = 'claude',
): Promise<McpToolInfo[]> {
  const prompt = `Call the ToolSearch tool once with query "${label}" and max_results 60. Then reply with only the exact tool names it returned, one per line, and nothing else.`
  return new Promise((resolve, reject) => {
    execFile(
      command,
      ['-p', prompt, '--output-format', 'text', '--max-turns', '4', '--setting-sources', ''],
      { cwd: repositoryPath, timeout: 150_000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        const tools = parseConnectorTools(String(stdout), server)
        if (tools.length > 0) resolve(tools)
        else reject(new Error(error ? error.message : `Claude Code returned no tools for "${label}".`))
      },
    )
  })
}

/** Everything Claude Code itself reports as connected for this folder, including account connectors. Read-only. */
export function discoverClaudeConnectors(repositoryPath: string, command = 'claude'): Promise<ConnectorInfo[]> {
  return new Promise((resolve) => {
    execFile(
      command,
      ['mcp', 'list'],
      { cwd: repositoryPath, timeout: 30_000, maxBuffer: 1024 * 1024 },
      (error, stdout) => resolve(error && !stdout ? [] : parseClaudeMcpList(String(stdout))),
    )
  })
}
