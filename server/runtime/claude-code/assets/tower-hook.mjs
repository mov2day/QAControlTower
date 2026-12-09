// Control Tower hook for Tower-driven Claude Code stages. Claude Code runs it for PreToolUse, PostToolUse and
// PostToolUseFailure with `onFailure: "block"`. It forwards the hook input to the Tower over the session's
// socket (argv[2]) and prints the Tower's decision. It has no dependencies and decides nothing itself: if the
// Tower cannot be reached or answers anything unexpected, it exits 2, which blocks the call.
import { connect } from 'node:net'

const socketPath = process.argv[2]
const TIMEOUT_MS = 20_000

function fail(message) {
  process.stderr.write(`Control Tower hook refused the call: ${message}\n`)
  process.exit(2)
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk) => (data += chunk))
    process.stdin.on('end', () => resolve(data))
    process.stdin.on('error', reject)
  })
}

function ask(request) {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath)
    let buffer = ''
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error('the Tower did not answer in time'))
    }, TIMEOUT_MS)
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`))
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      const newline = buffer.indexOf('\n')
      if (newline < 0) return
      clearTimeout(timer)
      socket.end()
      try {
        resolve(JSON.parse(buffer.slice(0, newline)))
      } catch (error) {
        reject(error)
      }
    })
    socket.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

try {
  if (!socketPath) fail('no Tower socket was given')
  const input = JSON.parse(await readStdin())
  const answer = await ask({ kind: 'hook', input })
  if (answer.decision === 'allow') process.exit(0)
  if (answer.decision === 'deny') {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: String(answer.reason ?? 'Denied by Control Tower.'),
        },
      }),
    )
    process.exit(0)
  }
  fail(answer.error ? String(answer.error) : 'unexpected answer from the Tower')
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
}
