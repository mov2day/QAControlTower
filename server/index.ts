import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import {
  STAGES,
  type Binding,
  type McpAccess,
  type ReviewPolicy,
  type Stage,
  type TowerState,
} from '../src/types.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE, migrateBinding } from './catalog.js'
import { COMPILER_VERSION } from './compile.js'
import { deployBinding, revokeInRepo } from './deploy.js'
import { discoverRepositories, discoverSkills } from './discovery.js'
import { discoverMcpServers } from './mcp.js'
import { InstancePool } from './opencode-server.js'
import { Orchestrator } from './orchestrator.js'
import { ProcessRegistry } from './process-registry.js'
import { DEFAULT_REVIEW_POLICY } from './review-policy.js'
import { Store } from './store.js'

const PORT = Number(process.env.PORT ?? 8787)
const TOWER_URL = `http://127.0.0.1:${PORT}`

const DATA_FILE = process.env.CT_DATA_FILE ?? join(process.cwd(), 'data', 'control-tower.json')

/** CT_REPOSITORY_ROOTS uses the platform path delimiter; otherwise common clone folders under $HOME. */
function defaultRepositoryRoots(): string[] {
  const configured = process.env.CT_REPOSITORY_ROOTS?.split(delimiter).filter(Boolean)
  if (configured?.length) return configured
  const home = homedir()
  const candidates = [
    join(home, 'GitHub'),
    join(home, 'Documents', 'GitHub'),
    join(home, 'code'),
    join(home, 'src'),
  ]
  const found = candidates.filter((path) => existsSync(path))
  return found.length ? found : [home]
}

const store = new Store<TowerState>(DATA_FILE, () => ({
  bindings: [],
  runs: [],
  audit: [],
  settings: {
    repositoryRoots: defaultRepositoryRoots(),
  },
}))

// Per port: only this Tower's successor may reap its servers, never a sibling Tower.
const registry = new ProcessRegistry(join(dirname(DATA_FILE), `opencode-processes.${PORT}.json`))
const pool = new InstancePool(registry)
const orchestrator = new Orchestrator(store, pool)

const readBody = (req: IncomingMessage) =>
  new Promise<Record<string, unknown>>((resolve, reject) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 5_000_000) reject(new Error('Request body too large.'))
    })
    req.on('end', () => {
      try {
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {})
      } catch {
        reject(new Error('Invalid JSON body.'))
      }
    })
  })

const send = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
  })
  res.end(JSON.stringify(value))
}

const findBinding = (id: string): Binding => {
  const binding = store.get().bindings.find((entry) => entry.id === id)
  if (!binding) throw new Error('Binding not found.')
  return binding
}

async function createBinding(repositoryPath: string, repositoryName: string): Promise<Binding> {
  const binding: Binding = {
    id: `bnd_${randomUUID().slice(0, 8)}`,
    repositoryName,
    repositoryPath,
    status: 'draft',
    policyVersion: 0,
    defaultModel: null,
    agents: cloneBuiltInAgents(),
    pipeline: structuredClone(DEFAULT_PIPELINE),
    budgets: { maxRunMinutes: 10, maxRepairAttempts: 2, maxReviewRounds: 2 },
    reviewPolicy: structuredClone(DEFAULT_REVIEW_POLICY),
    revokedSkills: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    publishedAt: null,
    revocation: null,
    lastDeployment: null,
  }
  await store.update((state) => {
    state.bindings.unshift(binding)
  })
  return binding
}

const route = (method: string, pattern: RegExp, url: URL, reqMethod: string) =>
  reqMethod === method ? pattern.exec(url.pathname) : null

/** Skill ids reach the filesystem on unmount, so only OpenCode's own name shape is accepted. */
const SKILL_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** MCP names become permission keys and agent ids, so only plain identifiers are accepted. */
const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/

function parseMcpAccess(value: unknown): McpAccess[] {
  if (!Array.isArray(value)) throw new Error('mcpAccess must be an array.')
  return value.map((raw) => {
    const entry = raw as Partial<McpAccess>
    if (typeof entry.server !== 'string' || !MCP_NAME.test(entry.server))
      throw new Error('Invalid MCP server name.')
    if (!Array.isArray(entry.tools) || !Array.isArray(entry.stages))
      throw new Error('mcpAccess needs tools and stages.')
    const tools = entry.tools.map((tool) => {
      if (typeof tool?.name !== 'string' || !MCP_NAME.test(tool.name))
        throw new Error('Invalid MCP tool name.')
      return { name: tool.name, write: tool.write !== false }
    })
    const stages = entry.stages.filter((stage): stage is Stage => STAGES.includes(stage as Stage))
    return { server: entry.server, tools, stages }
  })
}

function parseReviewPolicy(value: unknown): ReviewPolicy {
  const input = value as Partial<ReviewPolicy> | null
  if (
    !input ||
    typeof input.assertionChanges !== 'boolean' ||
    !Array.isArray(input.sensitivePaths) ||
    !input.sensitivePaths.every((pattern) => typeof pattern === 'string' && pattern.trim().length > 0)
  ) {
    throw new Error('reviewPolicy needs assertionChanges (boolean) and sensitivePaths (non-empty strings).')
  }
  return {
    assertionChanges: input.assertionChanges,
    sensitivePaths: input.sensitivePaths.map((p) => p.trim()),
  }
}

function requireRevocationReason(payload: Record<string, unknown>): string {
  const reason = String(payload.reason ?? '').trim()
  if (reason.length < 8) throw new Error('A reason of 8+ characters is required.')
  if (payload.confirmation !== 'REVOKE') throw new Error('Confirmation must be the word REVOKE.')
  return reason
}

async function publishBinding(bindingId: string): Promise<Binding> {
  const binding = findBinding(bindingId)
  if (binding.status === 'revoked') throw new Error('A revoked binding cannot be published.')
  const next: Binding = { ...binding, policyVersion: binding.policyVersion + 1 }
  const skills = await discoverSkills(binding.repositoryPath)
  const deployment = await deployBinding(next, skills, TOWER_URL)
  const saved = await store.update((state) => {
    const target = state.bindings.find((entry) => entry.id === binding.id)
    if (!target) throw new Error('Binding not found.')
    target.policyVersion = next.policyVersion
    target.status = 'published'
    target.publishedAt = new Date().toISOString()
    target.updatedAt = target.publishedAt
    target.lastDeployment = deployment
    state.audit.unshift({
      id: `evt_${randomUUID().slice(0, 8)}`,
      at: new Date().toISOString(),
      kind: 'deploy',
      title: `Policy v${next.policyVersion} published to ${target.repositoryName}`,
      detail: deployment.verification.ok
        ? `${deployment.files.length} file(s) written; effective permissions verified.`
        : `Verification problems: ${deployment.verification.problems.join(' | ')}`,
      bindingId: target.id,
      runId: null,
      stage: null,
      policyVersion: next.policyVersion,
      ruleId: null,
    })
    return target
  })
  // Pick up the new config on the next run.
  await pool.release(binding.repositoryPath)
  return saved
}

await store.load()
if (store.get().bindings.some((binding) => migrateBinding(structuredClone(binding)))) {
  await store.update((state) => {
    for (const binding of state.bindings) migrateBinding(binding)
  })
}

// A Tower killed without running its shutdown handlers leaves its OpenCode servers running.
for (const stale of await registry.reapStale()) {
  console.log(`[tower] reaped orphaned opencode serve pid=${stale.pid} (${stale.repositoryPath})`)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', TOWER_URL)
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
      'access-control-allow-headers': 'content-type',
    })
    return res.end()
  }

  try {
    const method = req.method ?? 'GET'

    if (route('GET', /^\/api\/state$/, url, method)) {
      return send(res, 200, { ...store.get(), compilerVersion: COMPILER_VERSION })
    }

    if (route('GET', /^\/api\/repositories$/, url, method)) {
      const state = store.get()
      const repositories = await discoverRepositories(state.settings.repositoryRoots)
      for (const repository of repositories) {
        repository.bindingId =
          state.bindings.find((binding) => binding.repositoryPath === repository.path)?.id ?? null
      }
      return send(res, 200, repositories)
    }

    if (route('GET', /^\/api\/skills$/, url, method)) {
      return send(res, 200, await discoverSkills(url.searchParams.get('repositoryPath')))
    }

    if (route('GET', /^\/api\/mcp$/, url, method)) {
      const repositoryPath = url.searchParams.get('repositoryPath')
      if (!repositoryPath) return send(res, 400, { error: 'repositoryPath is required.' })
      return send(res, 200, await discoverMcpServers(repositoryPath))
    }

    if (route('GET', /^\/api\/models$/, url, method)) {
      const repositoryPath = url.searchParams.get('repositoryPath')
      if (!repositoryPath) return send(res, 400, { error: 'repositoryPath is required.' })
      const instance = await pool.get(repositoryPath)
      const { providers } = await instance.providers()
      const models = providers.flatMap((provider) =>
        Object.entries(provider.models ?? {}).map(([id, model]) => ({
          id: `${provider.id}/${id}`,
          provider: provider.id,
          name: model.name ?? id,
        })),
      )
      return send(res, 200, models)
    }

    // --- plugin callbacks -------------------------------------------------
    const owner = route('GET', /^\/api\/plugin\/session\/(.+)$/, url, method)
    if (owner) {
      const found = orchestrator.ownerOf(decodeURIComponent(owner[1]))
      return send(res, found ? 200 : 404, found ?? { error: 'Unknown session.' })
    }

    if (route('POST', /^\/api\/plugin\/event$/, url, method)) {
      const payload = await readBody(req)
      const text = (key: string) => (typeof payload[key] === 'string' ? (payload[key] as string) : '')
      const ancestors = Array.isArray(payload.ancestors)
        ? payload.ancestors.filter((id): id is string => typeof id === 'string').slice(0, 5)
        : []
      await orchestrator.recordDecision(
        text('sessionID') || text('sessionId'),
        {
          kind: (text('kind') || 'allow') as 'allow',
          tool: text('tool'),
          target: text('target'),
          ruleId: text('ruleId'),
          detail: text('detail'),
        },
        ancestors,
      )
      return send(res, 202, { accepted: true })
    }

    // --- bindings ---------------------------------------------------------
    if (route('POST', /^\/api\/bindings$/, url, method)) {
      const payload = await readBody(req)
      const repositoryPath = String(payload.repositoryPath ?? '')
      const repositoryName = String(payload.repositoryName ?? '')
      if (!repositoryPath || !repositoryName) {
        return send(res, 400, { error: 'repositoryPath and repositoryName are required.' })
      }
      const existing = store.get().bindings.find((binding) => binding.repositoryPath === repositoryPath)
      if (existing) return send(res, 200, existing)
      return send(res, 201, await createBinding(repositoryPath, repositoryName))
    }

    const update = route('PUT', /^\/api\/bindings\/([^/]+)$/, url, method)
    if (update) {
      const payload = await readBody(req)
      const result = await store.update((state) => {
        const binding = state.bindings.find((entry) => entry.id === update[1])
        if (!binding) throw new Error('Binding not found.')
        if (binding.status === 'revoked') throw new Error('A revoked binding cannot be edited.')
        if (payload.agents) {
          const agents = payload.agents as Binding['agents']
          const revoked = new Set((binding.revokedSkills ?? []).map((entry) => entry.id))
          const blocked = agents.flatMap((agent) => agent.skills).find((id) => revoked.has(id))
          if (blocked) throw new Error(`Skill "${blocked}" is revoked and cannot be selected.`)
          binding.agents = agents
        }
        if (payload.pipeline) binding.pipeline = payload.pipeline as Binding['pipeline']
        if (payload.budgets) binding.budgets = payload.budgets as Binding['budgets']
        if (payload.reviewPolicy) binding.reviewPolicy = parseReviewPolicy(payload.reviewPolicy)
        if (payload.mcpAccess) binding.mcpAccess = parseMcpAccess(payload.mcpAccess)
        if ('defaultModel' in payload) binding.defaultModel = payload.defaultModel as string | null
        binding.updatedAt = new Date().toISOString()
        return binding
      })
      return send(res, 200, result)
    }

    const publish = route('POST', /^\/api\/bindings\/([^/]+)\/publish$/, url, method)
    if (publish) {
      if (findBinding(publish[1]).status === 'revoked') {
        return send(res, 409, { error: 'A revoked binding cannot be published.' })
      }
      return send(res, 200, await publishBinding(publish[1]))
    }

    const skillRevoke = route('POST', /^\/api\/bindings\/([^/]+)\/skills\/([^/]+)\/revoke$/, url, method)
    if (skillRevoke) {
      const [, id, skillId] = skillRevoke
      if (!SKILL_ID.test(skillId)) return send(res, 400, { error: 'Invalid skill id.' })
      const reason = requireRevocationReason(await readBody(req))
      const binding = findBinding(id)
      if (binding.status === 'revoked') return send(res, 409, { error: 'The binding is already revoked.' })
      await store.update((state) => {
        const target = state.bindings.find((entry) => entry.id === id)
        if (!target) throw new Error('Binding not found.')
        target.revokedSkills = (target.revokedSkills ?? []).filter((entry) => entry.id !== skillId)
        target.revokedSkills.push({ id: skillId, reason, at: new Date().toISOString() })
        for (const agent of target.agents) agent.skills = agent.skills.filter((entry) => entry !== skillId)
        target.updatedAt = new Date().toISOString()
        state.audit.unshift({
          id: `evt_${randomUUID().slice(0, 8)}`,
          at: target.updatedAt,
          kind: 'revocation',
          title: `Skill ${skillId} revoked for ${target.repositoryName}`,
          detail: reason,
          bindingId: target.id,
          runId: null,
          stage: null,
          policyVersion: target.policyVersion,
          ruleId: 'SKILL-REVOKED',
        })
      })
      // A revocation only protects anything once the repository enforces it.
      if (binding.status === 'published') return send(res, 200, await publishBinding(id))
      return send(res, 200, findBinding(id))
    }

    const skillRestore = route('POST', /^\/api\/bindings\/([^/]+)\/skills\/([^/]+)\/restore$/, url, method)
    if (skillRestore) {
      const [, id, skillId] = skillRestore
      const reason = String((await readBody(req)).reason ?? '').trim()
      if (reason.length < 8) return send(res, 400, { error: 'A reason of 8+ characters is required.' })
      const saved = await store.update((state) => {
        const target = state.bindings.find((entry) => entry.id === id)
        if (!target) throw new Error('Binding not found.')
        if (!(target.revokedSkills ?? []).some((entry) => entry.id === skillId)) {
          throw new Error('That skill is not revoked.')
        }
        target.revokedSkills = target.revokedSkills.filter((entry) => entry.id !== skillId)
        target.updatedAt = new Date().toISOString()
        state.audit.unshift({
          id: `evt_${randomUUID().slice(0, 8)}`,
          at: target.updatedAt,
          kind: 'system',
          title: `Skill ${skillId} restored for ${target.repositoryName}`,
          detail: `${reason} It stays unselected and unenforced until an agent selects it and the policy is republished.`,
          bindingId: target.id,
          runId: null,
          stage: null,
          policyVersion: target.policyVersion,
          ruleId: null,
        })
        return target
      })
      return send(res, 200, saved)
    }

    const revoke = route('POST', /^\/api\/bindings\/([^/]+)\/revoke$/, url, method)
    if (revoke) {
      const reason = requireRevocationReason(await readBody(req))
      const binding = findBinding(revoke[1])
      await revokeInRepo(binding, TOWER_URL)
      const saved = await store.update((state) => {
        const target = state.bindings.find((entry) => entry.id === binding.id)
        if (!target) throw new Error('Binding not found.')
        target.status = 'revoked'
        target.revocation = { reason, at: new Date().toISOString() }
        target.updatedAt = target.revocation.at
        state.audit.unshift({
          id: `evt_${randomUUID().slice(0, 8)}`,
          at: target.revocation.at,
          kind: 'revocation',
          title: `Binding revoked for ${target.repositoryName}`,
          detail: reason,
          bindingId: target.id,
          runId: null,
          stage: null,
          policyVersion: target.policyVersion,
          ruleId: 'BINDING-REVOKED',
        })
        return target
      })
      for (const run of store.get().runs) {
        if (run.bindingId === binding.id && (run.status === 'running' || run.status === 'awaiting_review')) {
          await orchestrator.cancel(run.id, `Binding revoked: ${reason}`)
        }
      }
      await pool.release(binding.repositoryPath)
      return send(res, 200, saved)
    }

    // --- runs -------------------------------------------------------------
    if (route('POST', /^\/api\/runs$/, url, method)) {
      const payload = await readBody(req)
      const binding = findBinding(String(payload.bindingId ?? ''))
      const task = String(payload.task ?? '').trim()
      if (task.length < 8) return send(res, 400, { error: 'Describe the task in 8+ characters.' })
      if (binding.status !== 'published') {
        return send(res, 409, { error: 'Publish the binding before starting a run.' })
      }
      if (!binding.lastDeployment?.verification.ok) {
        return send(res, 409, {
          error: 'The last deployment did not verify cleanly. Republish before running.',
        })
      }
      if ((binding.lastDeployment.compilerVersion ?? 1) < COMPILER_VERSION) {
        return send(res, 409, {
          error:
            'The deployed policy was compiled by an older Tower and lacks current protections. Republish before running.',
        })
      }
      return send(res, 201, await orchestrator.startRun(binding, task))
    }

    const review = route('POST', /^\/api\/runs\/([^/]+)\/review$/, url, method)
    if (review) {
      const payload = await readBody(req)
      const decision = payload.decision === 'approved' ? 'approved' : 'rejected'
      await orchestrator.review(review[1], payload.stage as Stage, decision, String(payload.note ?? ''))
      return send(
        res,
        200,
        store.get().runs.find((run) => run.id === review[1]),
      )
    }

    const cancel = route('POST', /^\/api\/runs\/([^/]+)\/cancel$/, url, method)
    if (cancel) {
      await orchestrator.cancel(cancel[1], 'Cancelled by operator.')
      return send(
        res,
        200,
        store.get().runs.find((run) => run.id === cancel[1]),
      )
    }

    return send(res, 404, { error: 'Not found' })
  } catch (error) {
    return send(res, 400, { error: error instanceof Error ? error.message : 'Server error' })
  }
})

server.listen(PORT, () => console.log(`Control Tower API listening on ${TOWER_URL}`))

// The control plane must stay up: a failed run can never take the governor down.
process.on('unhandledRejection', (reason) => {
  console.error('[tower] unhandled rejection:', reason)
})
process.on('uncaughtException', (error) => {
  console.error('[tower] uncaught exception:', error)
})

// SIGHUP is what Windows delivers when the console window is closed.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    void pool.stopAll().finally(() => process.exit(0))
  })
}
