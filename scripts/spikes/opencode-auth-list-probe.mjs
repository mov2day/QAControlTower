// Check whether OpenCode's auth-list output exposes a project-local environment credential.
// Uses an empty disposable home and a fake key; no personal credentials or network requests are needed.
// Run: node scripts/spikes/opencode-auth-list-probe.mjs
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'ct-opencode-auth-check-'))
try {
  const repo = join(root, 'repo')
  const home = join(root, 'home')
  mkdirSync(repo)
  mkdirSync(home)
  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    XDG_DATA_HOME: join(root, 'data'),
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_CACHE_HOME: join(root, 'cache'),
    XDG_STATE_HOME: join(root, 'state'),
  }
  const check = () => {
    const run = spawnSync('opencode', ['auth', 'list', '--pure'], {
      cwd: repo,
      env,
      encoding: 'utf8',
      timeout: 20_000,
    })
    const output = (run.stdout ?? '').replace(/\x1b\[[0-9;]*m/g, '')
    return {
      exit: run.status,
      mentionsOpenAI: /openai/i.test(output),
      mentionsEnvironment: /environment/i.test(output),
      mentionsApiKey: /api.?key/i.test(output),
      fakeValuePrinted: output.includes('FAKE_DISPOSABLE_DO_NOT_USE'),
    }
  }
  const before = check()
  writeFileSync(join(repo, '.env'), 'OPENAI_API_KEY=FAKE_DISPOSABLE_DO_NOT_USE\n')
  const after = check()
  console.log(JSON.stringify({ before, after }, null, 2))
  if (before.exit !== 0 || after.exit !== 0 || after.fakeValuePrinted) process.exitCode = 1
} finally {
  rmSync(root, { recursive: true, force: true })
}
