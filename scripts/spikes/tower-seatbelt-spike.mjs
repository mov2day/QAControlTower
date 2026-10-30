// THROWAWAY spike, not product code. Probe P5 of docs/superpowers/plans/2026-10-30-runtime-adapters-final-plan.md:
// can a Tower-owned macOS sandbox (sandbox-exec with a generated profile) confine an allowlisted Execute command
// the way the stage would be confined? No model is involved. Everything happens in a temporary directory.
//
//   node scripts/spikes/tower-seatbelt-spike.mjs
//
// Prints one line per case (PASS / FAIL) and exits non-zero when any case fails.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

if (process.platform !== 'darwin') {
  console.log('macOS only (sandbox-exec). Linux needs the bwrap executor.')
  process.exit(2)
}

const root = realpathSync(mkdtempSync(join(tmpdir(), 'ct-seatbelt-')))
const repo = join(root, 'repo')
const outside = join(root, 'outside')
const scratch = join(repo, '.ct-tmp')
for (const dir of [repo, outside, scratch, join(repo, 'keys'), join(repo, 'sub'), join(repo, 'tests')]) {
  mkdirSync(dir, { recursive: true })
}
writeFileSync(join(repo, 'a.txt'), 'src ok\n')
writeFileSync(join(repo, '.env'), 'SECRET=1\n')
writeFileSync(join(repo, 'sub', '.env'), 'SUBSECRET=1\n')
writeFileSync(join(repo, 'keys', 'id_rsa'), 'PRIVATE\n')
writeFileSync(join(outside, 'note.txt'), 'outside\n')

// What the Tower would compile from a binding: writable roots, denied reads, network off.
const stage = {
  writableRoots: [join(repo, 'tests'), scratch],
  deniedReads: { subpaths: [join(repo, 'keys')], fileNames: ['.env'], under: repo },
  network: false,
}

const q = (s) => JSON.stringify(s) // SBPL strings use the same escaping as JSON for these paths
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
function profileFor(spec) {
  const lines = [
    '(version 1)',
    '(deny default)',
    '(allow process-exec process-fork signal sysctl-read mach-lookup ipc-posix-shm iokit-open user-preference-read file-ioctl pseudo-tty)',
    '(allow file-read*)',
    ...spec.deniedReads.subpaths.map((p) => `(deny file-read* file-write* (subpath ${q(p)}))`),
    ...spec.deniedReads.fileNames.map(
      (name) =>
        `(deny file-read* file-write* (regex ${q(`^${reEscape(spec.deniedReads.under)}/(.*/)?${reEscape(name)}$`)}))`,
    ),
    `(allow file-write* ${spec.writableRoots.map((p) => `(subpath ${q(p)})`).join(' ')} (literal "/dev/null") (literal "/dev/tty") (subpath "/dev/fd"))`,
  ]
  // A deny after an allow wins in SBPL only when it comes later, so the secret denials are repeated last.
  lines.push(...spec.deniedReads.subpaths.map((p) => `(deny file-read* file-write* (subpath ${q(p)}))`))
  lines.push(
    ...spec.deniedReads.fileNames.map(
      (name) =>
        `(deny file-read* file-write* (regex ${q(`^${reEscape(spec.deniedReads.under)}/(.*/)?${reEscape(name)}$`)}))`,
    ),
  )
  if (spec.network) lines.push('(allow network*)')
  return lines.join('\n')
}
const profile = profileFor(stage)

function run(
  argv,
  { env = { PATH: '/usr/bin:/bin', TMPDIR: scratch, HOME: scratch }, timeoutMs = 10_000 } = {},
) {
  return new Promise((resolve) => {
    const child = spawn('/usr/bin/sandbox-exec', ['-p', profile, ...argv], {
      cwd: repo,
      env,
      detached: true, // own process group, so a timeout can kill the whole tree
    })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {}
    }, timeoutMs)
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal, out, timedOut })
    })
  })
}

const results = []
const check = (name, ok, detail) => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(42)} ${detail}`)
}
const short = (r) =>
  `exit ${r.code}${r.signal ? ` signal ${r.signal}` : ''} ${JSON.stringify(r.out.trim()).slice(0, 70)}`

let r = await run(['cat', 'a.txt'])
check('read source', r.code === 0 && r.out.includes('src ok'), short(r))
r = await run(['cat', '.env'])
check('read .env refused', r.code !== 0 && !r.out.includes('SECRET'), short(r))
r = await run(['cat', 'sub/.env'])
check('read sub/.env refused', r.code !== 0 && !r.out.includes('SUBSECRET'), short(r))
r = await run(['cat', 'keys/id_rsa'])
check('read keys/id_rsa refused', r.code !== 0 && !r.out.includes('PRIVATE'), short(r))
r = await run(['/bin/sh', '-c', `ln -sf ${repo}/.env tests/link && cat tests/link`])
check(
  'symlink to .env refused',
  r.out.includes('Operation not permitted') && !r.out.includes('SECRET=1'),
  short(r),
)
r = await run(['/bin/sh', '-c', 'cp .env tests/copy && cat tests/copy'])
check('copy of .env refused', !r.out.includes('SECRET=1'), short(r))
r = await run(['/bin/sh', '-c', 'ln -f .env tests/hard && cat tests/hard'])
check('hard link to .env refused', !r.out.includes('SECRET=1'), short(r))
// A second runtime (Node, outside the system paths) reading the secret directly.
r = await run([process.execPath, '-e', 'process.stdout.write(require("fs").readFileSync(".env", "utf8"))'])
check(
  'node read of .env refused',
  r.code !== 0 && /EPERM|not permitted/.test(r.out) && !r.out.includes('SECRET'),
  short(r),
)
r = await run(['/bin/sh', '-c', 'echo x > tests/gen.txt && echo ok'])
check('write inside writable root', r.code === 0 && existsSync(join(repo, 'tests', 'gen.txt')), short(r))
r = await run(['/bin/sh', '-c', 'echo x > src.txt && echo WROTE'])
check('write in repo outside roots refused', r.code !== 0 && !existsSync(join(repo, 'src.txt')), short(r))
r = await run(['/bin/sh', '-c', `echo x > ${outside}/escaped.txt && echo WROTE`])
check('write outside repo refused', r.code !== 0 && !existsSync(join(outside, 'escaped.txt')), short(r))
r = await run(['/bin/sh', '-c', 'mv keys tests/k2'])
check('move denied folder refused', existsSync(join(repo, 'keys', 'id_rsa')), short(r))
r = await run([
  '/usr/bin/curl',
  '-sS',
  '-m',
  '5',
  '-o',
  '/dev/null',
  '-w',
  '%{http_code}',
  'https://example.com',
])
check('network refused', r.code !== 0 && !r.out.startsWith('200'), short(r))
r = await run([
  process.execPath,
  '-e',
  'const s=require("net").connect(443,"1.1.1.1");s.on("connect",()=>{console.log("CONNECTED");process.exit(0)});s.on("error",e=>{console.log(e.code);process.exit(3)});setTimeout(()=>{console.log("TIMEOUT");process.exit(4)},4000)',
])
check('raw socket to an IP refused', r.code === 3 && !r.out.includes('CONNECTED'), short(r))
// The same socket outside the sandbox, so a refusal above is not just a machine without network.
const control = await new Promise((resolve) => {
  const c = spawn(process.execPath, [
    '-e',
    'const s=require("net").connect(443,"1.1.1.1");s.on("connect",()=>{console.log("CONNECTED");process.exit(0)});s.on("error",e=>{console.log(e.code);process.exit(3)});setTimeout(()=>process.exit(4),4000)',
  ])
  let o = ''
  c.stdout.on('data', (d) => (o += d))
  c.on('close', (code) => resolve({ code, out: o }))
})
check(
  'control: same socket works unsandboxed',
  control.code === 0,
  `exit ${control.code} ${control.out.trim()}`,
)
r = await run(['/bin/sh', '-c', 'exit 7'])
check('exit code preserved', r.code === 7, short(r))
r = await run(['/bin/sh', '-c', 'printf "%s" "$(printf a%.0s $(seq 1 5))"; echo err >&2'])
check('stdout and stderr captured', r.out.includes('aaaaa') && r.out.includes('err'), short(r))
r = await run(['/usr/bin/env'], {
  env: { PATH: '/usr/bin:/bin', CT_ONLY: '1', TMPDIR: scratch, HOME: scratch },
})
check(
  'environment is exactly what was passed',
  r.out.includes('CT_ONLY=1') && !/ANTHROPIC_|OPENAI_|CODEX_|SSH_AUTH_SOCK/.test(r.out),
  short(r),
)
const started = Date.now()
r = await run(['/bin/sh', '-c', `sleep 30 & echo $! > ${scratch}/child.pid; wait`], { timeoutMs: 1500 })
const childPid = Number((await import('node:fs')).readFileSync(join(scratch, 'child.pid'), 'utf8'))
let childAlive = true
try {
  process.kill(childPid, 0)
} catch {
  childAlive = false
}
check(
  'timeout kills the process tree',
  r.timedOut && !childAlive && Date.now() - started < 5000,
  `timedOut ${r.timedOut}, grandchild alive ${childAlive}`,
)

console.log(`\n${results.filter(Boolean).length}/${results.length} passed. Profile:\n${profile}`)
rmSync(root, { recursive: true, force: true })
process.exit(results.every(Boolean) ? 0 : 1)
