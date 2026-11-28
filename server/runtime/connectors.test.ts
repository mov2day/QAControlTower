// @vitest-environment node
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseClaudeMcpList } from './claude-code/connectors.js'
import { discoverDesktopPlugins } from './claude-code/plugins.js'

describe('claude mcp list', () => {
  it('reads account connectors, plugin servers and the person’s own, with their status', () => {
    const found = parseClaudeMcpList(
      [
        'Checking MCP server health…',
        '',
        'claude.ai Atlassian MCP: https://mcp.atlassian.com/v2/mcp - ✔ Connected',
        'plugin:design:figma: https://mcp.figma.com/mcp - ! Needs authentication',
        'mine: node /x/server.js --flag - ✗ Failed to connect',
      ].join('\n'),
    )
    expect(found.map((c) => [c.name, c.source, c.status])).toEqual([
      ['Atlassian MCP', 'account', 'Connected'],
      ['plugin:design:figma', 'plugin', 'Needs authentication'],
      ['mine', 'user', 'Failed to connect'],
    ])
    expect(found.every((c) => c.reachesRuns === false)).toBe(true)
  })
})

describe('desktop app plugins', () => {
  it('lists plugins from the Claude app’s own folder with their files', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ct-desk-'))
    const root = join(home, 'rpm', 'plugin_1')
    await mkdir(join(root, '.claude-plugin'), { recursive: true })
    await mkdir(join(root, 'skills', 'critique'), { recursive: true })
    await writeFile(join(root, 'skills', 'critique', 'SKILL.md'), '# c')
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'design', version: '1.2.0' }))
    await writeFile(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { figma: { url: 'https://f' } } }))
    const list = join(home, 'Library', 'Application Support', 'Claude', 'plugin-list', 'a', 'o')
    await mkdir(list, { recursive: true })
    await writeFile(join(list, 'plugins.json'), JSON.stringify({ plugins: [{ id: 'x', enabled: true, installPath: root }] }))
    const [plugin] = await discoverDesktopPlugins(home)
    expect(plugin).toMatchObject({ id: 'design@claude-desktop', enabled: true, installed: true, path: root })
    expect(plugin.contents).toMatchObject({ skills: ['critique'], mcpServers: ['plugin-design-figma'] })
  })
})

describe('connector tool names', () => {
  it('finds only the named connector’s tools in free text, once each', async () => {
    const { parseConnectorTools } = await import('./claude-code/connectors.js')
    const text = [
      'mcp__claude_ai_Atlassian_MCP__getJiraIssue',
      'mcp__claude_ai_Atlassian_MCP__createJiraIssue',
      'mcp__claude_ai_Atlassian_MCP__getJiraIssue',
      'mcp__claude_ai_Gmail__send',
    ].join('\n')
    expect(parseConnectorTools(text, 'claude_ai_Atlassian_MCP').map((tool) => [tool.name, tool.readOnly])).toEqual([
      ['createJiraIssue', null],
      ['getJiraIssue', null],
    ])
  })
})
