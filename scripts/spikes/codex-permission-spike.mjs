// THROWAWAY spike, not product code. Probe P1 of docs/superpowers/plans/2026-10-30-runtime-adapters-final-plan.md,
// plus the command/exec isolation cases of docs/adapters-scoping.md section 14.6: does a Codex permission profile
// deny secret reads through the app-server's `command/exec`, and where may that profile be defined? No model is
// involved and the person's own ~/.codex is never read or written: each case runs with a throwaway CODEX_HOME.
//
//   node scripts/spikes/codex-permission-spike.mjs
//
// Needs `codex` on PATH (tested with 0.165.0). Prints PASS / FAIL per case; exits non-zero when any case fails.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const version = spawnSync('codex', ['--version'], { encoding: 'utf8' }).stdout.trim()
const root = realpathSync(mkdtempSync(join(tmpdir(), 'ct-codex-perm-')))
const repo = join(root, 'repo')
const outside = join(root, 'outside')
for (const dir of [join(repo, '.codex'), join(repo, 'keys'), join(repo, 'sub'), outside])
  mkdirSync(dir, { recursive: true })
writeFileSync(join(repo, 'a.txt'), 'src ok\n')
writeFileSync(join(repo, '.env'), 'SECRET=1\n')
writeFileSync(join(repo, 'sub', '.env'), 'SUBSECRET=1\n')
writeFileSync(join(repo, 'keys', 'id_rsa'), 'PRIVATE\n')
spawnSync('git', ['init', '-q'], { cwd: repo })

const profileToml = (id) => `[permissions.${id}]
extends = ":workspace"
[permissions.${id}.filesystem]
${JSON.stringify(join(repo, 'keys'))} = "deny"
${JSON.stringify(join(repo, '**', '.env'))} = "deny"
`

/** One app-server per Codex home; returns a JSON-RPC caller. */
async function appServer(codexHome) {
  const child = spawn('codex', ['app-server'], {
    cwd: repo,
    env: { ...process.env, CODEX_HOME: codexHome },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  let buf = ''
  let id = 0
  const waits = {}
  child.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      try {
        const m = JSON.parse(line)
        if (m.id != null && waits[m.id]) waits[m.id](m)
      } catch {}
    }
  })
  const call = (method, params) =>
    new Promise((resolve) => {
      const n = ++id
      waits[n] = resolve
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n')
    })
  await call('initialize', {
    clientInfo: { name: 'ct-spike', version: '0' },
    capabilities: { experimentalApi: true },
  })
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n')
  return { call, close: () => child.kill() }
}

const results = []
const check = (name, ok, detail) => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(58)} ${detail}`)
}
const exec = async (server, command, extra) => {
  const r = await server.call('command/exec', { command, cwd: repo, timeoutMs: 15000, ...extra })
  const o = r.result ?? {}
  return { code: o.exitCode, out: `${o.stdout ?? ''}${o.stderr ?? ''}`, error: r.error?.message }
}
const show = (r) =>
  r.error ? `error: ${r.error.slice(0, 90)}` : `exit ${r.code} ${JSON.stringify(r.out.trim()).slice(0, 60)}`
const denied = (r) => r.code !== 0 && /not permitted|EPERM/i.test(r.out) && !/SECRET|PRIVATE/.test(r.out)

// A. Sandbox policies alone (section 14.6), no profile.
{
  const home = join(root, 'home-a')
  mkdirSync(home)
  const s = await appServer(home)
  const ws = {
    type: 'workspaceWrite',
    writableRoots: [repo],
    networkAccess: false,
    excludeTmpdirEnvVar: true,
    excludeSlashTmp: true,
  }
  const ro = { type: 'readOnly', networkAccess: false }
  let r = await exec(s, ['sh', '-c', 'echo x > inside.txt && echo ok'], { sandboxPolicy: ws })
  check('A1 write inside writable roots allowed', r.code === 0, show(r))
  r = await exec(s, ['sh', '-c', `echo x > ${outside}/escaped.txt`], { sandboxPolicy: ws })
  check(
    'A2 write outside writable roots refused',
    r.code !== 0 && !existsSync(join(outside, 'escaped.txt')),
    show(r),
  )
  r = await exec(s, ['sh', '-c', 'echo x > ro.txt'], { sandboxPolicy: ro })
  check('A3 write under readOnly refused', r.code !== 0 && !existsSync(join(repo, 'ro.txt')), show(r))
  r = await exec(s, ['curl', '-sS', '-m', '5', '-o', '/dev/null', 'https://example.com'], {
    sandboxPolicy: ws,
  })
  check('A4 network refused when off', r.code !== 0, show(r))
  r = await exec(s, ['sh', '-c', 'exit 7'], { sandboxPolicy: ro })
  check('A5 exit code passed through', r.code === 7, show(r))
  r = await exec(s, ['cat', '.env'], { sandboxPolicy: ro })
  check(
    'A6 readOnly alone does NOT deny reads (expected: readable)',
    r.code === 0 && r.out.includes('SECRET'),
    show(r),
  )
  s.close()
}

// B. Profile defined in the user layer (what the Tower driver controls through its own CODEX_HOME).
{
  const home = join(root, 'home-b')
  mkdirSync(home)
  writeFileSync(join(home, 'config.toml'), `default_permissions = ":workspace"\n${profileToml('ct_stage')}`)
  const s = await appServer(home)
  const p = { permissionProfile: 'ct_stage' }
  let r = await exec(s, ['cat', 'a.txt'], p)
  check('B1 source still readable', r.code === 0 && r.out.includes('src ok'), show(r))
  for (const [name, argv] of [
    ['B2 cat .env refused', ['cat', '.env']],
    ['B3 glob: sub/.env refused', ['cat', 'sub/.env']],
    ['B4 keys/id_rsa refused', ['cat', 'keys/id_rsa']],
    ['B5 through sh refused', ['sh', '-c', 'cat ./.env']],
    ['B6 copy refused', ['sh', '-c', 'cp .env copy && cat copy']],
    ['B7 hard link refused', ['sh', '-c', 'ln -f .env hard && cat hard']],
    ['B8 absolute symlink refused', ['sh', '-c', `ln -sf ${repo}/.env link && cat link`]],
    [
      'B9 node read refused',
      [process.execPath, '-e', 'process.stdout.write(require("fs").readFileSync(".env","utf8"))'],
    ],
  ]) {
    r = await exec(s, argv, p)
    check(name, denied(r), show(r))
  }
  r = await exec(s, ['sh', '-c', 'mv keys k2'], p)
  check('B10 moving the denied folder refused', existsSync(join(repo, 'keys', 'id_rsa')), show(r))
  r = await exec(s, ['cat', '.env'], { sandboxPolicy: { type: 'readOnly', networkAccess: false } })
  check('B11 a caller choosing another sandbox bypasses it (expected)', r.code === 0, show(r))
  s.close()
}

// C. Profile defined in the repository's .codex/config.toml (the manual-session path), untrusted then trusted.
writeFileSync(
  join(repo, '.codex', 'config.toml'),
  `default_permissions = "ct_repo"\n${profileToml('ct_repo')}`,
)
{
  const home = join(root, 'home-c')
  mkdirSync(home)
  const s = await appServer(home)
  const r = await exec(s, ['cat', '.env'], {})
  check(
    'C1 untrusted project: repo profile ignored (expected: readable)',
    r.code === 0 && r.out.includes('SECRET'),
    show(r),
  )
  s.close()
}
{
  const home = join(root, 'home-d')
  mkdirSync(home)
  writeFileSync(join(home, 'config.toml'), `[projects.${JSON.stringify(repo)}]\ntrust_level = "trusted"\n`)
  const s = await appServer(home)
  const cfg = await s.call('config/read', { cwd: repo, includeLayers: true })
  const origin = cfg.result?.origins?.default_permissions?.name?.type
  check(
    'C2 trusted project: default_permissions comes from the project',
    origin === 'project',
    `origin ${origin}`,
  )
  let r = await exec(s, ['cat', '.env'], {})
  check('C3 trusted project: default profile denies .env', denied(r), show(r))
  r = await exec(s, ['cat', 'a.txt'], {})
  check('C4 trusted project: source readable', r.code === 0, show(r))
  r = await exec(s, ['cat', '.env'], { permissionProfile: ':workspace' })
  check('C5 explicit :workspace bypasses the repo profile (expected)', r.code === 0, show(r))
  s.close()
}

console.log(
  `\nCodex ${version}, ${process.platform}: ${results.filter(Boolean).length}/${results.length} passed`,
)
rmSync(root, { recursive: true, force: true })
process.exit(results.every(Boolean) ? 0 : 1)
