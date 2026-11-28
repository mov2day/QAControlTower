import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { discoverCodexMcp, readMcpServerTable } from './mcp-discovery.js'
import type { TomlTable } from './toml.js'

const FAKE_SERVER = `
let buf=''
process.stdin.on('data',c=>{buf+=c;let i;while((i=buf.indexOf('\\n'))>=0){const m=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1)
if(m.id===1)out({jsonrpc:'2.0',id:1,result:{}})
if(m.id===2)out({jsonrpc:'2.0',id:2,result:{tools:[{name:'ping',description:'p',annotations:{readOnlyHint:true}}]}})}})
const out=m=>process.stdout.write(JSON.stringify(m)+'\\n')
`

const fixture = async () => {
  const towerHome = await mkdtemp(join(tmpdir(), 'ct-tower-'))
  const userHome = await mkdtemp(join(tmpdir(), 'ct-user-'))
  const repo = await mkdtemp(join(tmpdir(), 'ct-repo-'))
  await writeFile(join(userHome, 'fake.js'), FAKE_SERVER)
  return { towerHome, userHome, repo }
}

describe('Codex MCP discovery', () => {
  it('reads a config file’s servers and survives a missing one', async () => {
    const { userHome } = await fixture()
    expect(await readMcpServerTable(join(userHome, 'config.toml'))).toEqual({})
    await writeFile(
      join(userHome, 'config.toml'),
      'model = "x"\n[mcp_servers.docs]\nurl = "https://d.example"\n',
    )
    expect(Object.keys(await readMcpServerTable(join(userHome, 'config.toml')))).toEqual(['docs'])
  })

  it('lists the person’s own servers with their tools, allowed on request', async () => {
    const { towerHome, userHome, repo } = await fixture()
    await writeFile(
      join(userHome, 'config.toml'),
      [
        '[mcp_servers.mine]',
        `command = "${process.execPath}"`,
        `args = ["${join(userHome, 'fake.js')}"]`,
        '[mcp_servers.off]',
        'command = "never-started"',
        'enabled = false',
        '[mcp_servers.hosted]',
        'url = "https://h.example"',
      ].join('\n'),
    )
    const servers = await discoverCodexMcp({ repositoryPath: repo, effective: {}, towerHome, userHome })
    const byName = Object.fromEntries(servers.map((server) => [server.name, server]))
    expect(byName.mine).toMatchObject({ source: 'user', grantable: true, type: 'local', error: null })
    expect(byName.mine.tools.map((tool) => tool.name)).toEqual(['ping'])
    expect(byName.mine.note).toMatch(/never its secret values/)
    expect(byName.off).toMatchObject({ enabled: false, grantable: true, tools: [] })
    expect(byName.hosted).toMatchObject({ type: 'remote', grantable: true })
  })

  it('keeps the Tower’s and the repository’s servers grantable, and lets them hide a same-named user one', async () => {
    const { towerHome, userHome, repo } = await fixture()
    await mkdir(join(repo, '.codex'))
    await writeFile(join(repo, '.codex', 'config.toml'), '[mcp_servers.proj]\nurl = "https://p.example"\n')
    await writeFile(
      join(userHome, 'config.toml'),
      '[mcp_servers.proj]\nurl = "https://other.example"\n[mcp_servers.tow]\nurl = "https://t.example"\n',
    )
    const effective: Record<string, TomlTable> = {
      proj: { url: 'https://p.example' },
      tow: { url: 'https://t.example' },
    }
    const servers = await discoverCodexMcp({ repositoryPath: repo, effective, towerHome, userHome })
    expect(servers.map((server) => [server.name, server.source, server.grantable])).toEqual([
      ['proj', 'project', true],
      ['tow', 'tower', true],
    ])
  })

  it('never reads the Tower’s own home as the person’s', async () => {
    const { towerHome, repo } = await fixture()
    await writeFile(join(towerHome, 'config.toml'), '[mcp_servers.x]\nurl = "https://x.example"\n')
    expect(
      await discoverCodexMcp({ repositoryPath: repo, effective: {}, towerHome, userHome: towerHome }),
    ).toEqual([])
  })
})

describe('serverDefinition', () => {
  it('keeps how to reach a server and forwards environment names, never their values', async () => {
    const { serverDefinition } = await import('./mcp-discovery.js')
    expect(
      serverDefinition({
        command: 'npx',
        args: ['-y', 'pkg'],
        env: { TOKEN: 'secret-value' },
        env_vars: ['HOME'],
        enabled: false,
      } as TomlTable),
    ).toEqual({ command: 'npx', args: ['-y', 'pkg'], env_vars: ['TOKEN', 'HOME'] })
    expect(serverDefinition({ url: 'https://h.example', bearer_token_env_var: 'H_TOKEN' } as TomlTable)).toEqual({
      url: 'https://h.example',
      bearer_token_env_var: 'H_TOKEN',
    })
  })
})
