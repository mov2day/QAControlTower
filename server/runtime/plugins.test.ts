import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { discoverClaudePlugins } from './claude-code/plugins.js'
import { discoverCodexPlugins } from './codex/plugins.js'

const put = async (path: string, content: string) => {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}

describe('Claude plugin discovery', () => {
  it('lists installed plugins with contents and the winning enabled state', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ct-cl-'))
    const repo = await mkdtemp(join(tmpdir(), 'ct-repo-'))
    const root = join(home, 'plugins', 'cache', 'm', 'atl', '1.0.0')
    await put(
      join(home, 'plugins', 'installed_plugins.json'),
      JSON.stringify({ plugins: { 'atl@m': [{ installPath: root, version: '1.0.0' }], 'off@m': [] } }),
    )
    await put(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ description: 'Jira' }))
    await put(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { jira: { url: 'https://j' } } }))
    await put(join(root, 'skills', 'triage', 'SKILL.md'), '# t')
    await put(join(root, 'agents', 'helper.md'), '# a')
    await put(join(root, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [] } }))
    await put(join(home, 'settings.json'), JSON.stringify({ enabledPlugins: { 'atl@m': true, 'off@m': true } }))
    await put(join(repo, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'off@m': false } }))
    const plugins = await discoverClaudePlugins(repo, { home, configDir: home, managedDir: null })
    const byId = Object.fromEntries(plugins.map((plugin) => [plugin.id, plugin]))
    expect(byId['atl@m']).toMatchObject({ enabled: true, source: 'user', installed: true, description: 'Jira' })
    expect(byId['atl@m'].contents).toMatchObject({
      skills: ['triage'],
      agents: ['helper'],
      hooks: ['PreToolUse'],
      mcpServers: ['plugin-atl-jira'],
    })
    expect(byId['off@m']).toMatchObject({ enabled: false, source: 'project', installed: false })
  })
})

describe('Codex plugin discovery', () => {
  it('lists configured plugins and what the cached copy bundles', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ct-cx-'))
    const root = join(home, 'plugins', 'cache', 'mk', 'gh', 'abc')
    await put(
      join(home, 'config.toml'),
      '[plugins."gh@mk"]\nenabled = true\n[plugins."gone@mk"]\nenabled = false\n',
    )
    await put(join(root, '.codex-plugin', 'plugin.json'), JSON.stringify({ version: '0.1', description: 'GH' }))
    await put(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { github: { url: 'https://g' } } }))
    await put(join(root, 'skills', 'pr', 'SKILL.md'), '# pr')
    const plugins = await discoverCodexPlugins(home)
    expect(plugins.map((plugin) => [plugin.id, plugin.enabled, plugin.installed])).toEqual([
      ['gh@mk', true, true],
      ['gone@mk', false, false],
    ])
    expect(plugins[0].contents).toMatchObject({ skills: ['pr'], mcpServers: ['plugin-gh-github'] })
    const { readCodexPluginServers } = await import('./codex/plugins.js')
    expect(Object.keys(await readCodexPluginServers(home))).toEqual(['plugin-gh-github'])
  })
})

describe('settings files Claude Code cannot read', () => {
  it('treats a settings file with comments as empty, as Claude Code does', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ct-cl-'))
    const repo = await mkdtemp(join(tmpdir(), 'ct-repo-'))
    const root = join(home, 'plugins', 'cache', 'm', 'p', '1')
    await put(join(home, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'p@m': [{ installPath: root }] } }))
    await put(join(home, 'settings.json'), '{\n // comment\n "enabledPlugins": {"p@m": true}\n}')
    const [plugin] = await discoverClaudePlugins(repo, { home, configDir: home, managedDir: null })
    expect(plugin.enabled).toBe(false)
  })
})
