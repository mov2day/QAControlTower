// Control Tower MCP server for the Execute stage of Tower-driven Claude Code runs. Claude Code starts it over
// stdio (newline-delimited JSON-RPC). Its one tool, run_command, is forwarded to the Tower over the session's
// socket (argv[2]); the Tower checks the allowlist and runs the command in its sandboxed executor, so the exit
// code returned here is the real one. No dependencies.
import { connect } from 'node:net'
import { createInterface } from 'node:readline'

const socketPath = process.argv[2]

const TOOL = {
  name: 'run_command',
  description:
    'Runs one allowlisted verification command in the Tower sandbox and returns its real exit code and output. Pass the command as a list of arguments, for example ["npm", "test"]. Commands that are not on your allowlist are refused and not run.',
  inputSchema: {
    type: 'object',
    properties: { argv: { type: 'array', items: { type: 'string' }, minItems: 1 } },
    required: ['argv'],
    additionalProperties: false,
  },
}

function ask(request) {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath)
    let buffer = ''
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`))
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      const newline = buffer.indexOf('\n')
      if (newline < 0) return
      socket.end()
      try {
        resolve(JSON.parse(buffer.slice(0, newline)))
      } catch (error) {
        reject(error)
      }
    })
    socket.on('error', reject)
  })
}

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)

async function handle(message) {
  const { id, method, params } = message
  if (method === 'initialize') {
    return {
      protocolVersion: params?.protocolVersion ?? '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'tower', version: '1' },
    }
  }
  if (method === 'ping') return {}
  if (method === 'tools/list') return { tools: [TOOL] }
  if (method === 'tools/call') {
    if (params?.name !== TOOL.name)
      throw Object.assign(new Error(`Unknown tool ${params?.name}`), { code: -32602 })
    let answer
    try {
      answer = await ask({ kind: 'run', argv: params?.arguments?.argv })
    } catch (error) {
      answer = { exitCode: null, error: `The Tower could not be reached: ${error.message}` }
    }
    const isError = Boolean(answer.refused || answer.error || answer.exitCode === null)
    return {
      content: [{ type: 'text', text: JSON.stringify(answer, null, 2) }],
      ...(isError ? { isError } : {}),
    }
  }
  if (id === undefined) return undefined
  throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 })
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    send({ id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  try {
    const result = await handle(message)
    if (message.id !== undefined && result !== undefined) send({ id: message.id, result })
  } catch (error) {
    if (message.id !== undefined)
      send({ id: message.id, error: { code: error.code ?? -32603, message: error.message } })
  }
})
