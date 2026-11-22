// THROWAWAY spike, not product code. Step 5 of docs/web-and-mcp-access-plan.md: can Codex confine a sandboxed
// command to an allowlist of hosts? Uses `codex sandbox` (no model) in a temporary CODEX_HOME with one permission
// profile whose network table lists the allowed domains. Needs the network and `codex` on PATH.
//
//   node scripts/spikes/codex-network-allowlist.mjs [allowed-host] [other-host]
//
// Prints one line per case (PASS / FAIL) and exits non-zero when any case fails.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const allowed = process.argv[2] ?? 'www.example.com'
const other = process.argv[3] ?? 'www.iana.org'
const home = mkdtempSync(join(tmpdir(), 'ct-codex-net-'))
writeFileSync(
  join(home, 'config.toml'),
  [
    'default_permissions = "web"',
    '[features]',
    'network_proxy = true',
    '[permissions.web]',
    'extends = ":read-only"',
    '[permissions.web.network]',
    'enabled = true',
    '[permissions.web.network.domains]',
    `"${allowed}" = "allow"`,
    '',
  ].join('\n'),
)

const run = (...command) =>
  spawnSync('codex', ['sandbox', ...command], {
    env: { ...process.env, CODEX_HOME: home },
    encoding: 'utf8',
    timeout: 60_000,
  })
const status = (url, ...extra) => {
  const result = run('curl', '-sS', '-m', '15', ...extra, '-o', '/dev/null', '-w', '%{http_code}', url)
  return { code: result.stdout.trim(), error: result.stderr.trim() }
}

const cases = [
  ['allowed host is reachable', () => status(`https://${allowed}/`).code === '200'],
  ['plain http to the allowed host is reachable', () => status(`http://${allowed}/`).code === '200'],
  ['another host is refused at the proxy', () => /403/.test(status(`https://${other}/`).error)],
  [
    'a lookalike path does not satisfy the allowlist',
    () => /403/.test(status(`https://${other}/${allowed}/`).error),
  ],
  [
    'bypassing the proxy finds no route',
    () => status(`https://${allowed}/`, '--noproxy', '*').code !== '200',
  ],
  [
    'a raw socket is blocked',
    () =>
      /Operation not permitted|blocked/.test(
        run('python3', '-c', "import socket;socket.create_connection(('1.1.1.1',443),timeout=8)").stderr,
      ),
  ],
]

let failed = 0
for (const [name, check] of cases) {
  let ok = false
  try {
    ok = check()
  } catch {
    ok = false
  }
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
}
rmSync(home, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
