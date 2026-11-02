// Inspect provider metadata in isolated OpenCode instances with fake credentials. No model is called,
// no personal credential is read, and only provider/source labels (never secret values) are printed.
// Run: node scripts/spikes/opencode-provider-source-probe.mjs
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const port = probe.address().port
      probe.close(() => resolve(port))
    })
    probe.on('error', reject)
  })

const root = mkdtempSync(join(tmpdir(), 'ct-provider-source-'))
const children = []
try {
  const results = []
  for (const scenario of ['empty', 'project-key', 'saved-api', 'saved-oauth', 'oauth-and-project-key']) {
    const dir = join(root, scenario)
    const repo = join(dir, 'repo')
    const home = join(dir, 'home')
    const data = join(dir, 'data')
    mkdirSync(repo, { recursive: true })
    mkdirSync(home, { recursive: true })
    mkdirSync(join(data, 'opencode'), { recursive: true })
    spawnSync('git', ['init', '-q'], {
      cwd: repo,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
      stdio: 'ignore',
    })
    if (scenario === 'project-key' || scenario === 'oauth-and-project-key')
      writeFileSync(join(repo, '.env'), 'OPENAI_API_KEY=FAKE_PROJECT_KEY_DO_NOT_USE\n')
    if (scenario === 'saved-api' || scenario === 'saved-oauth' || scenario === 'oauth-and-project-key') {
      const credential =
        scenario === 'saved-api'
          ? { type: 'api', key: 'FAKE_SAVED_KEY_DO_NOT_USE' }
          : { type: 'oauth', access: 'FAKE_ACCESS', refresh: 'FAKE_REFRESH', expires: 4102444800000 }
      writeFileSync(join(data, 'opencode', 'auth.json'), JSON.stringify({ openai: credential }))
    }
    const port = await freePort()
    const env = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      XDG_DATA_HOME: data,
      XDG_CONFIG_HOME: join(dir, 'config'),
      XDG_CACHE_HOME: join(dir, 'cache'),
      XDG_STATE_HOME: join(dir, 'state'),
      OPENCODE_DISABLE_MODELS_FETCH: '1',
      OPENCODE_DISABLE_AUTOUPDATE: '1',
    }
    const child = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', String(port), '--pure'], {
      cwd: repo,
      env,
      stdio: 'ignore',
    })
    children.push(child)
    const url = `http://127.0.0.1:${port}`
    let response
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline && child.exitCode === null) {
      try {
        response = await fetch(`${url}/config/providers`, { signal: AbortSignal.timeout(1_000) })
        if (response.ok) break
      } catch {
        /* Wait for the disposable server to start. */
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    if (!response?.ok) throw new Error(`OpenCode did not answer for ${scenario}`)
    const body = await response.json()
    const provider = body.providers?.find((entry) => entry.id === 'openai')
    results.push({
      scenario,
      openaiListed: Boolean(provider),
      source: typeof provider?.source === 'string' ? provider.source : null,
      providerKeys: provider ? Object.keys(provider).sort() : [],
    })
    const exited =
      child.exitCode === null ? new Promise((resolve) => child.once('exit', resolve)) : Promise.resolve()
    child.kill('SIGTERM')
    await exited
  }
  console.log(JSON.stringify(results, null, 2))
} finally {
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM')
  rmSync(root, { recursive: true, force: true })
}
