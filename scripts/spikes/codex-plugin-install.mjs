// THROWAWAY spike, not product code. Can the Tower give a Tower-driven Codex run a plugin whole, from its own
// CODEX_HOME, without touching the person's ~/.codex? Builds a throwaway local marketplace with one plugin (a
// skill and an MCP server), then in a temporary CODEX_HOME asks `codex app-server` to add the marketplace, install
// the plugin and list what Codex then sees. No model is called, no sign-in is needed.
//
//   node scripts/spikes/codex-plugin-install.mjs
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'ct-codex-plugin-'))
const home = join(root, 'home')
const market = join(root, 'market')
const plugin = join(market, 'plugins', 'spike')
for (const dir of [home, join(market, '.agents', 'plugins'), join(plugin, '.codex-plugin'), join(plugin, 'skills', 'hello')]) {
  mkdirSync(dir, { recursive: true })
}
writeFileSync(
  join(market, '.agents', 'plugins', 'marketplace.json'),
  JSON.stringify({
    name: 'spikemk',
    plugins: [
      { name: 'spike', source: { source: 'local', path: './plugins/spike' }, policy: { installation: 'AVAILABLE', authentication: 'ON_USE' } },
    ],
  }),
)
writeFileSync(join(plugin, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'spike', version: '0.0.1', description: 'spike', skills: './skills/', mcpServers: './.mcp.json' }))
writeFileSync(join(plugin, 'skills', 'hello', 'SKILL.md'), '---\nname: hello\ndescription: says hello\n---\nSay hello.\n')
writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'node', args: ['x.js'] } } }))

const child = spawn('codex', ['app-server'], { cwd: root, env: { ...process.env, CODEX_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] })
let buffer = ''
let stderr = ''
const waits = new Map()
child.stderr.on('data', (c) => (stderr += c))
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  let n
  while ((n = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, n)
    buffer = buffer.slice(n + 1)
    try {
      const m = JSON.parse(line)
      if (typeof m.id === 'number') waits.get(m.id)?.(m)
    } catch {}
  }
})
let id = 0
const call = (method, params) =>
  new Promise((resolve) => {
    const my = ++id
    waits.set(my, resolve)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: my, method, params })}\n`)
    setTimeout(() => resolve({ error: { message: 'timeout' } }), 30_000)
  })

const show = (label, reply) => console.log(label, JSON.stringify(reply.error ?? reply.result).slice(0, 600))
try {
  show('initialize', await call('initialize', { clientInfo: { name: 'spike', version: '0' }, capabilities: null }))
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized' })}\n`)
  show('marketplace/add', await call('marketplace/add', { source: market }))
  show('plugin/list', await call('plugin/list', {}))
  show('plugin/install', await call('plugin/install', { pluginName: 'spike', marketplacePath: join(market, '.agents', 'plugins', 'marketplace.json') }))
  show('plugin/installed', await call('plugin/installed', {}))
  {
    const r = await call('skills/list', { cwds: [root], forceReload: true })
    console.log('skills:', (r.result?.data?.[0]?.skills ?? []).map((s) => `${s.name} [${s.scope}]`).join(', '))
  }
  show('config/read', await call('config/read', { includeLayers: false }))
} finally {
  child.kill()
  console.log('--- config.toml in the throwaway home:')
  console.log(existsSync(join(home, 'config.toml')) ? readFileSync(join(home, 'config.toml'), 'utf8') : '(none)')
  console.log('--- plugin cache:', existsSync(join(home, 'plugins')) ? readdirSync(join(home, 'plugins')) : '(none)')
  if (stderr.trim()) console.log('--- stderr:', stderr.slice(-400))
  console.log('person ~/.codex untouched by this script (CODEX_HOME was', home, ')')
  rmSync(root, { recursive: true, force: true })
}
