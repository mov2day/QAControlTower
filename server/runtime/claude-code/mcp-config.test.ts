import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { discoverClaudeMcpServers, readClaudeMcpConfigs } from './mcp-config.js'

describe('Claude Code MCP configuration', () => {
  it('merges user, project and folder servers and never offers the Tower server', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ct-home-'))
    const repo = await mkdtemp(join(tmpdir(), 'ct-repo-'))
    await writeFile(
      join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: { user: { command: 'u' }, tower: { command: 'x' } },
        projects: { [repo]: { mcpServers: { local: { url: 'https://l.example' } } } },
      }),
    )
    await writeFile(join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { proj: { command: 'p' } } }))
    const configs = await readClaudeMcpConfigs(repo, home)
    expect(Object.keys(configs).sort()).toEqual(['local', 'proj', 'user'])
  })

  it('lists a remote server for manual tool entry and survives a missing config', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ct-home-'))
    const repo = await mkdtemp(join(tmpdir(), 'ct-repo-'))
    expect(await discoverClaudeMcpServers(repo, home)).toEqual([])
    await writeFile(
      join(repo, '.mcp.json'),
      JSON.stringify({ mcpServers: { docs: { type: 'http', url: 'https://d.example' } } }),
    )
    const [server] = await discoverClaudeMcpServers(repo, home)
    expect(server).toMatchObject({ name: 'docs', type: 'remote', tools: [] })
    expect(server.error).toMatch(/add tool names manually/)
  })
})

describe('account connectors in discovery', () => {
  it('lists a claude.ai connector as a grantable server named as Claude Code names its tools', async () => {
    const { discoverClaudeMcpServers } = await import('./mcp-config.js')
    const servers = await discoverClaudeMcpServers('/nowhere', {
      home: '/nowhere',
      managedDir: null,
      connectors: async () => [
        { id: 'claude.ai Atlassian MCP', name: 'Atlassian MCP', description: null, runtime: 'claude-code', source: 'account', status: 'Connected', reachesRuns: false, note: '' },
        { id: 'claude.ai Gmail', name: 'Gmail', description: null, runtime: 'claude-code', source: 'account', status: 'Needs authentication', reachesRuns: false, note: '' },
      ],
    })
    expect(servers.map((s) => [s.name, s.source, s.grantable, s.enabled])).toEqual([
      ['claude_ai_Atlassian_MCP', 'account', true, true],
      ['claude_ai_Gmail', 'account', true, false],
    ])
  })
})
