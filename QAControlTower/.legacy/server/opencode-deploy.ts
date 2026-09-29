import { access, mkdir, readdir, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawn } from 'node:child_process'

export type DeploymentRequest = {
  repositoryPath: string
  agent: { id: string; description: string; system: string }
  skills: string[]
  permissions: Array<{ action: string; resource: string; effect: 'allow' | 'deny' | 'ask' }>
}

const launcher = 'C:\\Users\\27735189\\AppData\\Roaming\\npm\\opencode.cmd'

export async function discoverRepositories(root = 'C:\\GitHub') {
  const entries = await readdir(root, { withFileTypes: true })
  const repositories = await Promise.all(entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
    const path = join(root, entry.name)
    try { await access(join(path, '.git'), constants.F_OK); return { name: entry.name, path } } catch { return null }
  }))
  return repositories.filter((item): item is { name: string; path: string } => item !== null).sort((a, b) => a.name.localeCompare(b.name))
}

export async function deploy(request: DeploymentRequest) {
  const repositoryPath = resolve(request.repositoryPath)
  await access(repositoryPath, constants.R_OK | constants.W_OK)
  await access(join(repositoryPath, '.git'), constants.F_OK)
  if (!/^[a-z][a-z0-9-]{2,63}$/i.test(request.agent.id)) throw new Error('Agent ID must be 3-64 letters, digits, or hyphens.')
  if (!request.agent.system.trim()) throw new Error('A system instruction is required.')
  const rules = [
    { action: '*', resource: '*', effect: 'deny' as const },
    ...request.permissions,
    { action: 'skill', resource: '*', effect: 'deny' as const },
    ...request.skills.map((skill) => ({ action: 'skill', resource: skill, effect: 'allow' as const })),
  ]
  const config = {
    $schema: 'https://opencode.ai/config.json',
    default_agent: request.agent.id,
    skills: request.skills,
    permissions: rules,
    agents: { [request.agent.id]: { description: request.agent.description || request.agent.id, mode: 'primary', system: request.agent.system, permissions: rules } },
  }
  const directory = join(repositoryPath, '.opencode')
  await mkdir(directory, { recursive: true })
  const target = join(directory, 'opencode.jsonc')
  await writeFile(target, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  const runtime = await verifyRuntime(repositoryPath)
  return { repositoryPath, target, config, runtime }
}

function verifyRuntime(repositoryPath: string) {
  return new Promise<{ available: boolean; output: string }>((resolveResult) => {
    const child = spawn(launcher, [repositoryPath, '--help'], { cwd: repositoryPath, shell: true, windowsHide: true })
    let output = ''
    child.stdout.on('data', (data) => { output += data.toString() })
    child.stderr.on('data', (data) => { output += data.toString() })
    child.on('error', (error) => resolveResult({ available: false, output: error.message }))
    child.on('close', (code) => resolveResult({ available: code === 0, output: output.slice(0, 1200) }))
  })
}
