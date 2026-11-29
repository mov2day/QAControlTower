import { createHash, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import {
  DEFAULT_RUNTIME,
  RUNTIME_IDS,
  STAGES,
  isActiveRun,
  type AuditEvent,
  type AuditKind,
  type Webhook,
  type Binding,
  type McpAccess,
  type PluginAccess,
  type ReviewPolicy,
  type GuaranteeId,
  type RuntimeId,
  type Stage,
  type TowerState,
  type QueuedRun,
  type Run,
  type RunSource,
  type RunTrigger,
  type ScopeIntent,
  type TriggerOutcome,
  type DiscoveryResult,
} from '../src/types.js'
import { appendAudit, verifyAuditChain } from './audit.js'
import { sha256 } from './hash.js'
import { copySharedConfig, coverageFor, sharedHash } from './runtime-sync.js'
import { createSerializer } from './serial.js'
import { createMcpCache } from './mcp-cache.js'
import { connectorServerName, discoverClaudeConnectors, listClaudeConnectorTools } from './runtime/claude-code/connectors.js'
import { runtimePublishAudit } from './runtime/audit.js'
import { cloneBuiltInAgents, DEFAULT_PIPELINE, migrateBinding } from './catalog.js'
import { COMPILER_VERSION, policyFileStatus } from './policy.js'
import {
  approveInstruction,
  markPublished,
  skillDrift,
  SYSTEM_ACTOR,
  syncInstructionVersions,
  unapprovedInstructions,
  withoutPromptBodies,
  type Actor,
} from './instructions.js'
import { approveReinstatement, cancelReinstatement, requestReinstatement } from './reinstatement.js'
import {
  NotifyingStore,
  classifyAudit,
  checkWebhookUrl,
  deliver,
  redactHook,
  toNotification,
} from './notify.js'
import { findStale, rollout } from './rollout.js'
import { buildRunLedger } from './ledger.js'
import { computeMetrics } from './metrics.js'
import { probePolicy } from './probe.js'
import { preflightCheck } from './preflight.js'
import { TEMPLATES, applyTemplate } from './templates.js'
import {
  EMPTY_ORG_POLICY,
  configHash,
  configSnapshot,
  publishedBinding,
  narrowForDeploy,
  orgPolicyHash,
  restorePublishedConfig,
} from './org-policy.js'
import { managedSettingsFor } from './runtime/claude-code/managed-settings.js'
import { runtimeReadiness } from './runtime/readiness.js'
import { HARD_DENY_BASH, HARD_DENY_EDIT, HARD_DENY_READ } from './catalog.js'
import { listDirectory, safeDirectory, trackedFiles } from './repo-files.js'
import { checkRules } from './rules.js'
import { buildEvidence, evidenceMarkdown } from './evidence.js'
import { traceBatch, MAX_BATCH_EVENTS } from './trace-events.js'
import { discoverRepositories, discoverSkills } from './discovery.js'
import {
  STACK_SKILLS,
  detectTestStacks,
  importSkill,
  seedBuiltInSkills,
  skillsForAgent,
  AUTHORING_AGENTS,
  EXECUTION_AGENTS,
} from './builtin-skills.js'
import { InstancePool } from './opencode-server.js'
import { claudeBindingFor, createClaudeCodeAdapter } from './runtime/claude-code/adapter.js'
import { codexBindingFor, createCodexAdapter } from './runtime/codex/adapter.js'
import { createOpenCodeAdapter } from './runtime/opencode.js'
import { availableExecutors } from './runtime/executor.js'
import { createRuntimes, runtimeOf } from './runtime/registry.js'
import { applyRuntimeChecks, DESCRIBED_RUNTIMES, runtimeView } from './runtime/runtime-checks.js'
import { TESTED_VERSIONS, versionCheck } from './runtime/versions.js'
import { Orchestrator, resolveRunScope, type ControlOptions } from './orchestrator.js'
import { runSummary } from './run-logic.js'
import { createStaticUi } from './static-ui.js'
import { summarizeTestHistory } from './test-history.js'
import {
  QUEUE_LIMIT_PER_BINDING,
  headsOfQueue,
  newQueueId,
  newTriggerId,
  newTriggerToken,
  nextOccurrence,
  placeholdersOf,
  publicTrigger,
  renderTask,
  scheduleState,
  tokenMatches,
} from './triggers.js'
import { ControlError } from './run-control.js'
import { ProcessRegistry } from './process-registry.js'
import { DEFAULT_REVIEW_POLICY } from './review-policy.js'
import {
  BadRequest,
  NotFound,
  bindingPatch,
  createBindingBody,
  replicateBody,
  createTokenBody,
  emergencyDenyBody,
  orgPolicyBody,
  applyTemplateBody,
  connectorToolsBody,
  importSkillBody,
  probeBody,
  webhookBody,
  rolloutBody,
  rulesCheckBody,
  patternCountsBody,
  parseBody,
  reasonBody,
  reviewBody,
  controlBody,
  retentionBody,
  ingestBody,
  credentialBody,
  stopBody,
  revokeBody,
  SKILL_ID,
  startRunBody,
  createTriggerBody,
  updateTriggerBody,
  fireTriggerBody,
} from './schemas.js'
import {
  allowedRequestOrigins,
  AuthStore,
  FailedAuthThrottle,
  bearerToken,
  can,
  requiredPermission,
  verifyPluginRequest,
  type Principal,
} from './security.js'
import { ArtifactRejected, ArtifactStore, deliveryOf, safeName } from './artifact-store.js'
import { EvidenceRepository, type ProducerCredential } from './evidence-repo.js'
import { buildEvidenceV2 } from './export-v2.js'
import { buildFailures } from './failures.js'
import { LIMITS, IngestionRejected, ingestReport, attemptIdsOf } from './ingestion/pipeline.js'
import { seedProposals, syncMemoryFile } from './memory-files.js'
import { createInspector } from './inspector.js'
import { applyArtifactPolicy, retainUntilFor, sweepRetention } from './retention.js'
import { SqliteTowerStore } from './sqlite-store.js'
import { StorageError, Store, type StateStore } from './store.js'

const PORT = Number(process.env.PORT ?? 8787)
const HOST = process.env.CT_HOST ?? '127.0.0.1'
const TOWER_URL = `http://127.0.0.1:${PORT}`
const csv = (value: string | undefined) =>
  value
    ?.split(',')
    .map((entry) => entry.trim())
    .filter(Boolean) ?? []
const csvPaths = (value: string | undefined) => value?.split(delimiter).filter(Boolean) ?? []
const allowed = allowedRequestOrigins(
  PORT,
  csv(process.env.CT_ALLOWED_HOSTS),
  csv(process.env.CT_ALLOWED_ORIGINS),
)

const DATA_FILE = process.env.CT_DATA_FILE ?? join(process.cwd(), 'data', 'control-tower.db')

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

const seedState = (): TowerState => ({
  bindings: [],
  runs: [],
  audit: [],
  settings: { repositoryRoots: defaultRepositoryRoots() },
})

// SQLite by default (a previous control-tower.json beside it is imported once); a .json path keeps the file store.
const baseStore: StateStore<TowerState> = DATA_FILE.endsWith('.json')
  ? new Store<TowerState>(DATA_FILE, seedState)
  : new SqliteTowerStore(DATA_FILE, seedState, DATA_FILE.replace(/\.db$/, '.json'))

// Notifications follow the audit log: whatever a mutation records can be forwarded to a webhook.
const deliveryLog: { at: string; webhookId: string; event: string; ok: boolean; error?: string }[] = []
const allowPrivateHooks = process.env.CT_ALLOW_PRIVATE_WEBHOOKS === '1'

function dispatch(events: AuditEvent[], hooks: Webhook[]) {
  for (const audit of events) {
    const event = classifyAudit(audit)
    if (!event) continue
    for (const hook of hooks) {
      if (hook.events.length > 0 && !hook.events.includes(event)) continue
      void deliver(hook, toNotification(event, audit), {
        allowPrivate: allowPrivateHooks,
        towerUrl: process.env.CT_PUBLIC_URL,
      }).then((result) => {
        deliveryLog.unshift({
          at: new Date().toISOString(),
          webhookId: hook.id,
          event,
          ok: result.ok,
          error: result.error,
        })
        deliveryLog.length = Math.min(deliveryLog.length, 50)
        if (!result.ok) console.error(`[notify] ${event} to ${redactHook(hook).host} failed: ${result.error}`)
      })
    }
  }
}

const store: StateStore<TowerState> = new NotifyingStore(baseStore, dispatch)

const auth = new AuthStore(join(dirname(DATA_FILE), 'auth.json'), process.env.CT_API_TOKEN)
const authThrottle = new FailedAuthThrottle()
const staticUi = createStaticUi(process.env.CT_UI_DIR ?? join(process.cwd(), 'dist'))

// Per port: only this Tower's successor may reap its servers, never a sibling Tower.
const registry = new ProcessRegistry(join(dirname(DATA_FILE), `opencode-processes.${PORT}.json`))
const pool = new InstancePool(registry)
const artifactAccess = new Map<string, number>()
const durable = baseStore instanceof SqliteTowerStore ? baseStore : null
const inspector = durable ? createInspector(durable.database) : null
const auditRepo = inspector?.audit ?? null
const kit =
  durable && inspector
    ? {
        repo: new EvidenceRepository(durable.database),
        artifacts: new ArtifactStore(join(dirname(DATA_FILE), 'artifacts')),
        roots: csvPaths(process.env.CT_EVIDENCE_ROOTS),
      }
    : null
/** Looks something up and says what happened: found, none, failed (with why), or not offered by this runtime. */
async function discover<T>(
  lookup: ((repositoryPath: string) => Promise<T[]>) | undefined,
  repositoryPath: string,
): Promise<DiscoveryResult<T>> {
  const checkedAt = new Date().toISOString()
  if (!lookup) return { status: 'unsupported', items: [], checkedAt }
  try {
    const items = await lookup(repositoryPath)
    return { status: items.length > 0 ? 'found' : 'none', items, checkedAt }
  } catch (error) {
    return { status: 'failed', items: [], error: error instanceof Error ? error.message : String(error), checkedAt }
  }
}
const publishedOrNull = (binding: Binding | null) =>
  binding ? structuredClone(publishedBinding(binding)) : null
const mcpCache = createMcpCache()
const runtimes = createRuntimes([
  createOpenCodeAdapter(pool),
  createClaudeCodeAdapter({
    driver: {
      binding: (path) => store.read((state) => publishedOrNull(claudeBindingFor(state.bindings, path))),
    },
  }),
  createCodexAdapter({
    binding: (path) => store.read((state) => publishedOrNull(codexBindingFor(state.bindings, path))),
  }),
])
const orchestrator = new Orchestrator(store, runtimes, inspector, inspector?.memory ?? null)

const readRaw = (req: IncomingMessage, limit = 5_000_000) =>
  new Promise<string>((resolve, reject) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > limit) {
        reject(new BadRequest('Request body too large.'))
        req.destroy()
      }
    })
    req.on('end', () => resolve(raw))
    req.on('error', reject)
  })

const parseJson = (raw: string): unknown => {
  try {
    return raw ? JSON.parse(raw) : {}
  } catch {
    throw new BadRequest('Invalid JSON body.')
  }
}

const readBody = async (req: IncomingMessage) => parseJson(await readRaw(req))

const sendText = (res: ServerResponse, status: number, type: string, text: string, filename?: string) => {
  res.writeHead(status, {
    'content-type': `${type}; charset=utf-8`,
    ...(filename ? { 'content-disposition': `attachment; filename="${filename}"` } : {}),
  })
  res.end(text)
}

const send = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(value))
}

// One binding, run or the settings, copied alone: store.get() copies every run to reach them.
const bindingById = (id: string) =>
  store.read((state) => structuredClone(state.bindings.find((entry) => entry.id === id)))
const runById = (id: string) =>
  store.read((state) => structuredClone(state.runs.find((entry) => entry.id === id)))
const settings = () => store.read((state) => structuredClone(state.settings))

const findBinding = (id: string): Binding => {
  const binding = bindingById(id)
  if (!binding) throw new NotFound('Binding not found.')
  return binding
}

async function createBinding(
  repositoryPath: string,
  repositoryName: string,
  runtime: RuntimeId = DEFAULT_RUNTIME,
): Promise<Binding> {
  const binding: Binding = {
    id: `bnd_${randomUUID().slice(0, 8)}`,
    repositoryName,
    repositoryPath,
    ...(runtime === DEFAULT_RUNTIME ? {} : { runtime }),
    status: 'draft',
    policyVersion: 0,
    defaultModel: null,
    agents: cloneBuiltInAgents(),
    pipeline: structuredClone(DEFAULT_PIPELINE),
    // One patch round is usually enough; a second rarely fixed anything and each costs a full stage.
    budgets: {
      maxRunMinutes: 10,
      maxRepairAttempts: 2,
      maxReviewRounds: 1,
      reviewRoundsByStage: { implement: 2 },
      onRoundsExhausted: 'accept',
    },
    reviewPolicy: structuredClone(DEFAULT_REVIEW_POLICY),
    revokedSkills: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    publishedAt: null,
    revocation: null,
    lastDeployment: null,
  }
  syncInstructionVersions(binding, SYSTEM_ACTOR)
  await store.update((state) => {
    state.bindings.unshift(binding)
  })
  return binding
}

const route = (method: string, pattern: RegExp, url: URL, reqMethod: string) =>
  reqMethod === method ? pattern.exec(url.pathname) : null

/** MCP names become permission keys and agent ids, so only plain identifiers are accepted. */
const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/

const PLUGIN_ID = /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,199}$/
const PLUGIN_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/

function parsePluginAccess(value: unknown): PluginAccess[] {
  if (!Array.isArray(value)) throw new Error('pluginAccess must be an array.')
  const names = (raw: unknown) => {
    if (!Array.isArray(raw)) throw new Error('pluginAccess needs skills and agents.')
    return raw.map((name) => {
      if (typeof name !== 'string' || !PLUGIN_NAME.test(name)) throw new Error('Invalid plugin skill or agent name.')
      return name
    })
  }
  return value.map((raw) => {
    const entry = raw as Partial<PluginAccess>
    if (typeof entry.id !== 'string' || !PLUGIN_ID.test(entry.id)) throw new Error('Invalid plugin id.')
    const granted = Array.isArray(entry.grantedTools)
      ? entry.grantedTools.map((item) => {
          if (typeof item?.server !== 'string' || !MCP_NAME.test(item.server) || !Array.isArray(item.tools))
            throw new Error('Invalid plugin grantedTools.')
          return { server: item.server, tools: item.tools.map(String) }
        })
      : []
    return {
      id: entry.id,
      skills: names(entry.skills),
      agents: names(entry.agents),
      ...(granted.length > 0 ? { grantedTools: granted } : {}),
      ...(Array.isArray(entry.stages)
        ? { stages: entry.stages.filter((stage): stage is Stage => STAGES.includes(stage as Stage)) }
        : {}),
      ...(typeof entry.version === 'string' ? { version: entry.version.slice(0, 100) } : {}),
      ...(typeof entry.contentHash === 'string' && /^[0-9a-f]{16}$/.test(entry.contentHash)
        ? { contentHash: entry.contentHash }
        : {}),
    }
  })
}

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

/** Publishes run one at a time per binding, so two of them can never derive the same policy version. */
const serializePublish = createSerializer()

/**
 * 'draft' publishes the saved configuration. 'enforced' redeploys the last published configuration with today's
 * revocations and organisation policy, leaving unpublished edits (and their approvals) exactly as they are.
 */
type PublishMode = 'draft' | 'enforced'

function publishBinding(bindingId: string, actor: string, mode: PublishMode = 'draft'): Promise<Binding> {
  return serializePublish(bindingId, () => publishBindingNow(bindingId, actor, mode))
}

async function publishBindingNow(bindingId: string, actor: string, mode: PublishMode): Promise<Binding> {
  const binding = findBinding(bindingId)
  if (binding.status === 'revoked') throw new Error('A revoked binding cannot be published.')
  // What is deployed, taken once and before any await, so edits made while deploying cannot slip in or be marked published.
  const enforcing = mode === 'enforced' && Boolean(binding.lastDeployment?.config)
  const source: Binding = structuredClone(enforcing ? publishedBinding(binding) : binding)
  const expectedVersion = binding.policyVersion
  if (!enforcing && binding.governance?.requireInstructionApproval) {
    const pending = unapprovedInstructions(binding)
    if (pending.length > 0) {
      throw new Error(`Instruction changes need approval before publishing: ${pending.join(', ')}.`)
    }
  }
  const sentInstructions = source.agents.map((agent) => ({ agentId: agent.id, hash: sha256(agent.prompt) }))
  const next: Binding = { ...source, policyVersion: expectedVersion + 1 }
  const skills = await discoverSkills(binding.repositoryPath)
  const org = settings().orgPolicy ?? null
  const deployment = await runtimes.forBinding(binding).materializer.deploy({
    binding: narrowForDeploy(next, org),
    skills,
    towerUrl: TOWER_URL,
    pluginSecret: auth.pluginSecret(binding.id),
    orgDeny: settings().emergencyDeny ?? null,
  })
  // The readback describes one invocation; record which, and fold in the version and required guarantees.
  const launch = await runtimes
    .forBinding(binding)
    .introspection.launchContext(binding.repositoryPath, 'tower')
    .catch(() => null)
  const executors = (await availableExecutors()).map((executor) => executor.id)
  deployment.verification = applyRuntimeChecks(deployment.verification, { binding: next, launch, executors })
  deployment.orgPolicyHash = orgPolicyHash(org)
  deployment.configHash = configHash(source)
  deployment.config = structuredClone(configSnapshot(source))
  const saved = await store.update((state) => {
    const target = state.bindings.find((entry) => entry.id === binding.id)
    if (!target) throw new NotFound('Binding not found.')
    if (target.policyVersion !== expectedVersion) {
      throw new ControlError('The policy version changed while this was publishing. Try again.', 409, 'conflict')
    }
    const runtimeEvents = runtimePublishAudit(
      target,
      deployment.verification.launch,
      launch,
      actor,
      next.policyVersion,
    )
    target.policyVersion = next.policyVersion
    target.status = 'published'
    target.publishedAt = new Date().toISOString()
    target.updatedAt = target.publishedAt
    target.lastDeployment = deployment
    markPublished(target, next.policyVersion, sentInstructions)
    appendAudit(state, {
      actor,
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
    for (const event of runtimeEvents) appendAudit(state, event)
    return target
  })
  // Pick up the new config on the next run.
  await runtimes.forBinding(binding).driver.release(binding.repositoryPath)
  return saved
}

if (!durable) {
  console.warn(
    '[tower] JSON state file in use: the Run Inspector (durable traces, full audit history) is disabled. Run `pnpm migrate:sqlite` to move to SQLite.',
  )
}
if (durable?.migration.applied.length) {
  console.log(`[tower] database migrated: ${durable.migration.applied.join(', ')}`)
  if (durable.migration.backup)
    console.log(`[tower] backup of the previous database: ${durable.migration.backup}`)
}
await store.load()
{
  const recovered = await orchestrator.recover()
  if (recovered.held.length) {
    console.warn(
      `[tower] ${recovered.held.length} run(s) were in flight at the last shutdown and now wait for an operator: ${recovered.held.join(', ')}`,
    )
  }
}
const bootstrapToken = await auth.load()
if (bootstrapToken) {
  console.log('[tower] No API tokens existed, so an admin token was created. It is shown once:')
  console.log(`[tower]   ${bootstrapToken}`)
  console.log('[tower] Paste it into the UI sign-in, or set CT_API_TOKEN to choose your own.')
}
// Built-in prompt upgrades and bindings from before instruction history get a recorded revision.
const needsMigration = store.get().bindings.some((binding) => {
  const copy = structuredClone(binding)
  return migrateBinding(copy) || syncInstructionVersions(copy, SYSTEM_ACTOR).length > 0
})
if (needsMigration) {
  await store.update((state) => {
    for (const binding of state.bindings) {
      migrateBinding(binding)
      syncInstructionVersions(binding, SYSTEM_ACTOR)
    }
  })
}

// Policies carry an expiry. While the Tower runs it keeps them fresh; if it stops, repositories
// fail closed (or run out a short grace period) instead of trusting a stale file forever.
const tamperReported = new Set<string>()
async function renewPolicies(force = false) {
  const state = store.get()
  for (const binding of state.bindings) {
    if (binding.status !== 'published' || !binding.lastDeployment) continue
    try {
      const result = await runtimes
        .forBinding(binding)
        .materializer.renewPolicy(
          binding,
          auth.pluginSecret(binding.id),
          state.settings.emergencyDeny ?? null,
          new Date(),
          force,
        )
      if (result === 'tampered' && !tamperReported.has(binding.id)) {
        tamperReported.add(binding.id)
        await store.update((draft) => {
          appendAudit(draft, {
            actor: 'system',
            kind: 'alert',
            title: `Policy file in ${binding.repositoryName} does not match its signature`,
            detail: 'The plugin there is failing closed. Publish again to replace the file.',
            bindingId: binding.id,
            runId: null,
            stage: null,
            policyVersion: binding.policyVersion,
            ruleId: 'POLICY-TAMPERED',
          })
        })
      }
      if (result !== 'tampered') tamperReported.delete(binding.id)
    } catch (error) {
      console.error(`[tower] could not renew the policy for ${binding.repositoryName}:`, error)
    }
  }
}
if (kit && durable) {
  const sweep = () =>
    void sweepRetention({ db: durable.database, evidence: kit.repo, artifacts: kit.artifacts, store }).catch(
      (error) => console.error('[tower] retention sweep failed:', error),
    )
  sweep()
  setInterval(sweep, 60 * 60_000).unref()
}
await renewPolicies()
setInterval(() => void renewPolicies(), 5 * 60_000).unref()

// A Tower killed without running its shutdown handlers leaves its OpenCode servers running.
for (const stale of await registry.reapStale()) {
  console.log(`[tower] reaped orphaned opencode serve pid=${stale.pid} (${stale.repositoryPath})`)
}

/** Every check a run must pass before it starts, whoever or whatever asked for it. */
async function startGovernedRun(
  bindingId: string,
  task: string,
  actor: string,
  scope?: ScopeIntent,
): Promise<Run> {
  const binding = findBinding(bindingId)
  const refuse = (message: string) => new ControlError(message, 409, 'not_ready')
  const emergency = settings().emergencyDeny
  if (emergency) throw refuse(`An emergency deny is in force: ${emergency.reason}`)
  if (binding.status !== 'published') throw refuse('Publish the binding before starting a run.')
  if (!binding.lastDeployment?.verification.ok)
    throw refuse('The last deployment did not verify cleanly. Republish before running.')
  if ((binding.lastDeployment.compilerVersion ?? 1) < COMPILER_VERSION)
    throw refuse(
      'The deployed policy was compiled by an older Tower and lacks current protections. Republish before running.',
    )
  if ((binding.lastDeployment.orgPolicyHash ?? '') !== orgPolicyHash(settings().orgPolicy))
    throw refuse(
      'The organisation policy changed since this repository was published. Publish again to apply it.',
    )
  const drift = skillDrift(binding, await discoverSkills(binding.repositoryPath))
  if (drift.length > 0)
    throw refuse(
      `Skill content changed since it was published (${drift.map((entry) => `${entry.id}: ${entry.reason}`).join(', ')}). Review it and republish.`,
    )
  // A runtime upgraded since publishing may no longer be one the Tower was tested with.
  const runtime = runtimeOf(binding)
  if (TESTED_VERSIONS[runtime].onUntested === 'refuse') {
    const launch = await runtimes
      .forBinding(binding)
      .introspection.launchContext(binding.repositoryPath, 'tower')
      .catch(() => null)
    const check = versionCheck(runtime, launch?.version ?? null)
    if (check.action === 'refuse')
      throw refuse(check.message ?? 'This runtime version is not one the Tower was tested with.')
  }
  return orchestrator.startRun(publishedBinding(binding), task, actor, scope)
}

interface RunRequest {
  bindingId: string
  task: string
  scope?: ScopeIntent
  source: RunSource
  triggerId: string | null
  requestedBy: string
}

type RunRequestOutcome = { run: Run } | { queued: QueuedRun }

/** Starts a run, or with `queueIfBusy` lets it wait its turn while the repository has one in progress. */
async function requestRun(request: RunRequest, queueIfBusy: boolean): Promise<RunRequestOutcome> {
  // Refuse now, not after waiting in the queue, a request whose own ceiling leaves it nothing it may run.
  // An unpublished repository is refused for that reason first, by the checks every run must pass.
  const target = findBinding(request.bindingId)
  const blocked =
    target.status === 'published'
      ? resolveRunScope(publishedBinding(target), request.task, request.scope).blocked
      : undefined
  if (blocked) throw new ControlError(blocked, 409, 'scope_blocked')
  // Stop at the door when the request itself explicitly asks for something the policy forbids.
  if (target.status === 'published') {
    const check = preflightCheck(target, request.task, (probe) =>
      probePolicy(
        {
          binding: target,
          org: settings().orgPolicy,
          emergencyDeny: settings().emergencyDeny,
          towerUrl: TOWER_URL,
        },
        probe,
      ),
    )
    if (!check.ok) {
      await store.update((state) => {
        appendAudit(state, {
          actor: request.requestedBy,
          kind: 'scope',
          title: 'Run refused before start: request asks for something the policy forbids',
          detail: `${request.task.slice(0, 200)}\n${check.findings.map((f) => `${f.kind} ${f.target} [${f.ruleId}]`).join('; ')}`,
          bindingId: target.id,
          runId: null,
          stage: null,
          policyVersion: target.policyVersion,
          ruleId: check.findings[0]?.ruleId ?? null,
        })
      })
      throw new ControlError(check.message, 409, 'preflight_blocked')
    }
  }
  const waiting = store.read(
    (state) =>
      (state.settings.runQueue ?? []).filter((entry) => entry.bindingId === request.bindingId).length,
  )
  // Runs already waiting go first: a new request joins the back instead of slipping in ahead of them.
  if (!(queueIfBusy && waiting > 0)) {
    try {
      return {
        run: await startGovernedRun(request.bindingId, request.task, request.requestedBy, request.scope),
      }
    } catch (error) {
      if (!(queueIfBusy && error instanceof ControlError && error.code === 'run_active')) throw error
    }
  }
  if (waiting >= QUEUE_LIMIT_PER_BINDING)
    throw new ControlError(`${waiting} runs are already waiting for this repository.`, 409, 'queue_full')
  const queued: QueuedRun = {
    id: newQueueId(),
    bindingId: request.bindingId,
    task: request.task,
    ...(request.scope ? { scope: request.scope } : {}),
    source: request.source,
    triggerId: request.triggerId,
    requestedBy: request.requestedBy,
    requestedAt: new Date().toISOString(),
  }
  await store.update((state) => {
    ;(state.settings.runQueue ??= []).push(queued)
    appendAudit(state, {
      actor: request.requestedBy,
      kind: 'system',
      title: 'Run queued: the repository is busy',
      detail: request.task,
      bindingId: request.bindingId,
      runId: null,
      stage: null,
      policyVersion: null,
      ruleId: null,
    })
  })
  return { queued }
}

const triggerById = (id: string) =>
  store.read((state) => structuredClone((state.settings.triggers ?? []).find((entry) => entry.id === id)))

const noteTrigger = (id: string, outcome: TriggerOutcome, detail: string, runId: string | null = null) =>
  store.update((state) => {
    const target = (state.settings.triggers ?? []).find((entry) => entry.id === id)
    if (target) target.last = { at: new Date().toISOString(), outcome, runId, detail }
  })

/** Runs a trigger's task now, and records on the trigger what came of it. */
async function fireTrigger(trigger: RunTrigger, task: string, by: string): Promise<RunRequestOutcome> {
  try {
    const outcome = await requestRun(
      {
        bindingId: trigger.bindingId,
        task,
        scope: trigger.scope,
        source: trigger.kind,
        triggerId: trigger.id,
        requestedBy: by,
      },
      true,
    )
    if ('run' in outcome) await noteTrigger(trigger.id, 'started', 'Run started.', outcome.run.id)
    else await noteTrigger(trigger.id, 'queued', 'Waiting for the repository to be free.')
    return outcome
  } catch (error) {
    await noteTrigger(trigger.id, 'refused', error instanceof Error ? error.message : String(error))
    throw error
  }
}

let ticking = false

/** Fires the schedules that are due, then starts whatever is waiting for a repository that is now free. */
async function tickTriggers(now = new Date()) {
  if (ticking) return
  ticking = true
  try {
    for (const trigger of store.read((state) => structuredClone(state.settings.triggers ?? []))) {
      const due = scheduleState(trigger, now)
      if (due === 'waiting' || !trigger.schedule) continue
      const next = nextOccurrence(trigger.schedule, now).toISOString()
      await store.update((state) => {
        const target = (state.settings.triggers ?? []).find((entry) => entry.id === trigger.id)
        if (target) target.nextRunAt = next
      })
      if (due === 'missed') {
        await noteTrigger(trigger.id, 'skipped', 'The Tower was not running at the scheduled time.')
        continue
      }
      const stillWaiting = store.read((state) =>
        (state.settings.runQueue ?? []).some((entry) => entry.triggerId === trigger.id),
      )
      if (stillWaiting) {
        await noteTrigger(trigger.id, 'skipped', 'The previous scheduled run is still waiting.')
        continue
      }
      // A refusal is recorded on the trigger; one schedule failing must not stop the others.
      await fireTrigger(trigger, trigger.task, `schedule ${trigger.name}`).catch(() => undefined)
    }

    for (const entry of headsOfQueue(store.read((state) => structuredClone(state.settings.runQueue ?? [])))) {
      const dequeue = (state: TowerState) => {
        state.settings.runQueue = (state.settings.runQueue ?? []).filter((queued) => queued.id !== entry.id)
      }
      // Removed while this pass was running: someone took it out of the queue.
      if (!store.read((state) => (state.settings.runQueue ?? []).some((queued) => queued.id === entry.id)))
        continue
      try {
        const run = await startGovernedRun(entry.bindingId, entry.task, entry.requestedBy, entry.scope)
        await store.update(dequeue)
        if (entry.triggerId)
          await noteTrigger(entry.triggerId, 'started', 'Run started from the queue.', run.id)
      } catch (error) {
        if (error instanceof ControlError && error.code === 'run_active') continue
        const reason = error instanceof Error ? error.message : String(error)
        await store.update((state) => {
          dequeue(state)
          appendAudit(state, {
            actor: 'system',
            kind: 'system',
            title: 'Queued run could not start and was dropped',
            detail: `${reason} Task: ${entry.task}`,
            bindingId: entry.bindingId,
            runId: null,
            stage: null,
            policyVersion: null,
            ruleId: null,
          })
        })
        if (entry.triggerId) await noteTrigger(entry.triggerId, 'refused', reason)
      }
    }
  } catch (error) {
    console.error('[triggers] tick failed:', error)
  } finally {
    ticking = false
  }
}

const TRIGGER_TICK_MS = Math.max(250, Number(process.env.CT_TRIGGER_TICK_MS) || 15_000)
setInterval(() => void tickTriggers(), TRIGGER_TICK_MS).unref()

/** A bounded non-negative integer query parameter. */
function pageParam(url: URL, name: string, fallback: number, max: number): number {
  const value = Number(url.searchParams.get(name))
  return Number.isInteger(value) && value >= 0 && url.searchParams.has(name) ? Math.min(value, max) : fallback
}

/** Plugin callbacks carry a per-binding HMAC; the secret is derived, never stored with the binding. */
function pluginAuthorised(req: IncomingMessage, method: string, target: string, body: string): boolean {
  const binding = req.headers['x-ct-binding']
  const timestamp = req.headers['x-ct-timestamp']
  const signature = req.headers['x-ct-signature']
  if (typeof binding !== 'string' || typeof timestamp !== 'string' || typeof signature !== 'string')
    return false
  if (!store.read((state) => state.bindings.some((entry) => entry.id === binding))) return false
  return verifyPluginRequest(auth.pluginSecret(binding), { timestamp, signature }, method, target, body)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', TOWER_URL)
  const method = req.method ?? 'GET'

  // DNS-rebinding guard: a hostile page resolving its own name to 127.0.0.1 still sends its own Host.
  if (!allowed.hosts.has(String(req.headers.host ?? '')))
    return send(res, 403, { error: 'Host not allowed.' })

  // With a build present (`pnpm build`), the Tower serves its own UI and needs no second process.
  if (await staticUi(method, url.pathname, res).catch(() => false)) return

  const origin = req.headers.origin
  if (origin) {
    if (!allowed.origins.has(origin)) return send(res, 403, { error: 'Origin not allowed.' })
    res.setHeader('access-control-allow-origin', origin)
    res.setHeader('access-control-expose-headers', 'etag')
    res.setHeader('vary', 'Origin')
  }
  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
      'access-control-allow-headers': 'content-type,authorization,if-none-match',
    })
    return res.end()
  }

  try {
    let principal: Principal = { id: 'plugin', name: 'plugin', role: 'viewer' }
    let producer: ProducerCredential | null = null
    let viaTrigger = false
    if (!url.pathname.startsWith('/api/plugin/')) {
      const bearer = bearerToken(req.headers.authorization)
      const address = req.socket.remoteAddress ?? 'unknown'
      const wait = authThrottle.retryAfter(address)
      if (wait > 0) {
        res.setHeader('retry-after', String(wait))
        return send(res, 429, { error: `Too many failed sign-ins. Try again in ${wait} seconds.` })
      }
      if (bearer?.startsWith('ctt_')) {
        // A trigger token can fire exactly its own trigger, and nothing else.
        const fire = method === 'POST' ? /^\/api\/triggers\/([^/]+)\/fire$/.exec(url.pathname) : null
        const trigger = fire ? triggerById(fire[1]) : undefined
        if (!trigger || !tokenMatches(trigger, bearer)) {
          authThrottle.fail(address)
          return send(res, 401, { error: 'Authentication required.' })
        }
        viaTrigger = true
        principal = { id: trigger.id, name: `trigger ${trigger.name}`, role: 'viewer' }
      } else if (bearer?.startsWith('ctp_')) {
        // A producer credential can submit evidence for exactly one run (and attempt), and nothing else.
        const submit = /^\/api\/runs\/([^/]+)\/(ingestions|artifacts)$/.exec(url.pathname)
        producer = kit ? kit.repo.authenticate(bearer) : null
        if (!producer) {
          authThrottle.fail(address)
          return send(res, 401, { error: 'Authentication required.' })
        }
        if (method !== 'POST' || !submit || submit[1] !== producer.runId) {
          return send(res, 403, { error: 'This credential can only submit evidence for its own run.' })
        }
        principal = { id: producer.id, name: `producer ${producer.label}`, role: 'viewer' }
      } else {
        const found = auth.authenticate(bearer)
        if (!found) {
          // A request with no token is a signed-out page, not a guess.
          if (bearer) authThrottle.fail(address)
          return send(res, 401, { error: 'Authentication required.' })
        }
        if (!can(found.role, requiredPermission(method, url.pathname))) {
          return send(res, 403, { error: `Your role (${found.role}) cannot do that.` })
        }
        principal = found
      }
    }
    const actor = producer || viaTrigger ? principal.name : `${principal.name} (${principal.role})`
    const who: Actor = { id: principal.id, label: actor }

    if (route('GET', /^\/api\/state$/, url, method)) {
      // The UI polls this, so it carries the recent window; /api/audit and /api/runs page through the rest.
      const auditLimit = pageParam(url, 'auditLimit', 100, 1000)
      const runLimit = pageParam(url, 'runLimit', 50, 500)
      // Serialised inside the read, so nothing is copied; stage outputs and diffs stay behind /api/runs/:id.
      const body = store.read((state) =>
        JSON.stringify({
          ...state,
          // Webhook URLs and secrets never leave the admin-only /api/webhooks.
          settings: {
            ...state.settings,
            webhooks: undefined,
            triggers: (state.settings.triggers ?? []).map(publicTrigger),
            orgPolicyHash: orgPolicyHash(state.settings.orgPolicy),
          },
          bindings: state.bindings.map((entry) => ({
            ...withoutPromptBodies(entry),
            // The published configuration is as large as the binding; it is served on request instead.
            lastDeployment: entry.lastDeployment ? { ...entry.lastDeployment, config: undefined } : null,
            currentConfigHash: configHash(entry),
          })),
          audit: state.audit.slice(0, auditLimit),
          runs: state.runs.slice(0, runLimit).map(runSummary),
          auditTotal: durable ? durable.auditTotal() : state.audit.length,
          runTotal: state.runs.length,
          storage: { ...store.health(), engine: durable ? 'sqlite' : 'json', inspector: durable !== null },
          compilerVersion: COMPILER_VERSION,
        }),
      )
      // Most polls find nothing new: the tag lets the browser skip the download and the re-render.
      const etag = `W/"${createHash('sha1').update(body).digest('base64url')}"`
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag })
        return res.end()
      }
      res.writeHead(200, { 'content-type': 'application/json', etag })
      return res.end(body)
    }

    if (route('GET', /^\/api\/metrics$/, url, method)) {
      const days = pageParam(url, 'days', 30, 365) || 30
      const runtime = url.searchParams.get('runtime')
      const launchPath = url.searchParams.get('launchPath')
      if (runtime && !['opencode', 'claude-code', 'codex', 'unknown'].includes(runtime))
        return send(res, 400, { error: 'Unknown runtime filter.' })
      if (launchPath && !['tower', 'manual', 'unknown'].includes(launchPath))
        return send(res, 400, { error: 'Unknown launch path filter.' })
      const metrics = store.read((state) =>
        computeMetrics(state, days, new Date(), {
          ...(runtime ? { runtime: runtime as 'opencode' | 'claude-code' | 'codex' | 'unknown' } : {}),
          ...(launchPath ? { launchPath: launchPath as 'tower' | 'manual' | 'unknown' } : {}),
        }),
      )
      const since = new Date(Date.now() - days * 86_400_000).toISOString()
      const groups =
        inspector && (!launchPath || launchPath === 'unknown')
          ? inspector.trace
              .unattributedUsageByRuntime(since)
              .filter((row) => !runtime || row.runtime === runtime)
          : null
      const manual = groups
        ? groups.reduce(
            (sum, row) => ({
              sessions: sum.sessions + row.sessions,
              messages: sum.messages + row.messages,
              tokens: sum.tokens + row.tokens,
              cost: Math.round((sum.cost + row.cost) * 10_000) / 10_000,
            }),
            { sessions: 0, messages: 0, tokens: 0, cost: 0 },
          )
        : null
      return send(res, 200, {
        ...metrics,
        usage: {
          ...metrics.usage,
          manual,
          unattributedByRuntime: groups,
        },
      })
    }

    if (route('GET', /^\/api\/audit$/, url, method)) {
      const limit = pageParam(url, 'limit', 100, 500)
      const offset = pageParam(url, 'offset', 0, 1_000_000)
      const runtime = url.searchParams.get('runtime')
      const launchPath = url.searchParams.get('launchPath')
      if (runtime && !['opencode', 'claude-code', 'codex', 'unknown'].includes(runtime))
        return send(res, 400, { error: 'Unknown runtime filter.' })
      if (launchPath && !['tower', 'manual', 'unknown'].includes(launchPath))
        return send(res, 400, { error: 'Unknown launch path filter.' })
      if (!auditRepo) {
        const state = store.get()
        const all = state.audit.filter((event) => {
          const run = event.runId ? state.runs.find((entry) => entry.id === event.runId) : undefined
          const equals = (name: string, value: string | null | undefined) => {
            const expected = url.searchParams.get(name)
            return !expected || expected === value
          }
          const from = url.searchParams.get('from')
          const to = url.searchParams.get('to')
          const text = url.searchParams.get('text')?.toLowerCase()
          return (
            (!runtime || (run?.launch?.runtime ?? 'unknown') === runtime) &&
            (!launchPath || (run?.launch?.launchPath ?? 'unknown') === launchPath) &&
            equals('actor', event.actor) &&
            equals('bindingId', event.bindingId) &&
            equals('runId', event.runId) &&
            equals('kind', event.kind) &&
            equals('ruleId', event.ruleId) &&
            equals('stage', event.stage) &&
            (!from || event.at >= from) &&
            (!to || event.at <= to) &&
            (!text || event.title.toLowerCase().includes(text) || event.detail.toLowerCase().includes(text))
          )
        })
        return send(res, 200, {
          events: all.slice(offset, offset + limit),
          total: all.length,
          nextCursor: null,
        })
      }
      const param = (name: string) => url.searchParams.get(name) ?? undefined
      const cursor = url.searchParams.has('cursor')
        ? pageParam(url, 'cursor', 0, Number.MAX_SAFE_INTEGER)
        : null
      return send(
        res,
        200,
        auditRepo.query(
          {
            actor: param('actor'),
            bindingId: param('bindingId'),
            runId: param('runId'),
            kind: param('kind') as AuditKind | undefined,
            ruleId: param('ruleId'),
            stage: param('stage') as Stage | undefined,
            runtime: (runtime || undefined) as import('../src/types.js').AuditFilter['runtime'],
            launchPath: (launchPath || undefined) as import('../src/types.js').AuditFilter['launchPath'],
            from: param('from'),
            to: param('to'),
            text: param('text'),
          },
          cursor,
          limit,
          offset,
        ),
      )
    }

    if (route('GET', /^\/api\/runs$/, url, method)) {
      const limit = pageParam(url, 'limit', 50, 500)
      const offset = pageParam(url, 'offset', 0, 1_000_000)
      const bindingId = url.searchParams.get('bindingId')
      // Serialised before anything else can run, so the page needs no copy.
      return store.read((state) => {
        const all = state.runs.filter((run) => !bindingId || run.bindingId === bindingId)
        return send(res, 200, { runs: all.slice(offset, offset + limit), total: all.length })
      })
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

    // Only repositories the Tower already knows about: a stack probe or an import reads that folder.
    const knownRepository = (path: string | null): boolean => {
      if (!path) return true
      const state = store.get()
      return (
        state.bindings.some((binding) => binding.repositoryPath === path) ||
        state.settings.repositoryRoots.some((root) => dirname(path) === root)
      )
    }

    if (route('GET', /^\/api\/skills$/, url, method)) {
      return send(res, 200, await discoverSkills(url.searchParams.get('repositoryPath')))
    }

    // Which test stacks a repository uses, and the built-in skills each would mount on which agents.
    if (route('GET', /^\/api\/stacks$/, url, method)) {
      const repositoryPath = url.searchParams.get('repositoryPath')
      if (!repositoryPath || !knownRepository(repositoryPath))
        return send(res, 400, { error: 'Unknown repository.' })
      const detected = await detectTestStacks(repositoryPath)
      return send(
        res,
        200,
        detected.map((entry) => ({
          ...entry,
          label: STACK_SKILLS[entry.stack].label,
          skills: Object.fromEntries(
            [...AUTHORING_AGENTS, ...EXECUTION_AGENTS].map((agent) => [
              agent,
              skillsForAgent(entry.stack, agent),
            ]),
          ),
        })),
      )
    }

    // Copies a discovered skill into the catalog as an editable one (also how a built-in is forked).
    if (route('POST', /^\/api\/mcp\/connector-tools$/, url, method)) {
      const body = parseBody(connectorToolsBody, await readBody(req))
      if (!knownRepository(body.repositoryPath)) return send(res, 400, { error: 'Unknown repository.' })
      // The label is the connector's own name, found from what Claude Code reports, never from the request.
      const connector = (await discoverClaudeConnectors(body.repositoryPath)).find(
        (item) => item.source === 'account' && connectorServerName(item.id) === body.server,
      )
      if (!connector) return send(res, 404, { error: 'No such connector on your account.' })
      try {
        return send(res, 200, await listClaudeConnectorTools(body.repositoryPath, body.server, connector.name))
      } catch (error) {
        return send(res, 502, { error: error instanceof Error ? error.message : 'Listing failed.' })
      }
    }

    if (route('POST', /^\/api\/skills\/import$/, url, method)) {
      const body = parseBody(importSkillBody, await readBody(req))
      const repositoryPath = body.repositoryPath ?? null
      if (!knownRepository(repositoryPath)) return send(res, 400, { error: 'Unknown repository.' })
      const imported = await importSkill({ id: body.id, repositoryPath, as: body.as })
      await store.update((state) => {
        appendAudit(state, {
          actor,
          kind: 'system',
          title: `Skill ${body.id} imported into the catalog as ${imported.id}`,
          detail: `Content hash ${imported.hash}. Select it on an agent and publish to use it.`,
          bindingId: null,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: null,
        })
      })
      return send(res, 201, { id: imported.id, hash: imported.hash })
    }

    if (route('GET', /^\/api\/runtimes$/, url, method)) {
      const executors = (await availableExecutors()).map((executor) => executor.id)
      const views = await Promise.all(
        DESCRIBED_RUNTIMES.map(async (id) => {
          const adapter = (RUNTIME_IDS as readonly string[]).includes(id)
          const launch = adapter
            ? await runtimes
                .forId(id as RuntimeId)
                .introspection.launchContext(homedir(), 'tower')
                .catch(() => null)
            : null
          const view = runtimeView(id, adapter, launch)
          return { ...view, readiness: await runtimeReadiness(view, executors) }
        }),
      )
      return send(res, 200, { platform: process.platform, executors, runtimes: views })
    }

    if (route('GET', /^\/api\/mcp$/, url, method)) {
      const repositoryPath = url.searchParams.get('repositoryPath')
      if (!repositoryPath) return send(res, 400, { error: 'repositoryPath is required.' })
      // The repository's own runtime decides where its MCP servers are configured.
      const target = resolve(repositoryPath)
      const runtime =
        (url.searchParams.get('runtime') as RuntimeId | null) ??
        store.read(
          (state) =>
            state.bindings.find(
              (binding) => binding.status !== 'revoked' && resolve(binding.repositoryPath) === target,
            )?.runtime,
        ) ??
        DEFAULT_RUNTIME
      if (!(RUNTIME_IDS as readonly string[]).includes(runtime)) {
        return send(res, 400, { error: `Unsupported runtime "${runtime}".` })
      }
      return send(
        res,
        200,
        await mcpCache.get(
          `${runtime}\u0000${target}`,
          () => runtimes.forId(runtime).introspection.mcpServers(repositoryPath),
          { refresh: url.searchParams.get('refresh') === '1' },
        ),
      )
    }

    if (route('GET', /^\/api\/plugins$/, url, method)) {
      const repositoryPath = url.searchParams.get('repositoryPath')
      if (!repositoryPath) return send(res, 400, { error: 'repositoryPath is required.' })
      const wanted = url.searchParams.get('runtime') ?? DEFAULT_RUNTIME
      if (!(RUNTIME_IDS as readonly string[]).includes(wanted)) {
        return send(res, 400, { error: `Unsupported runtime "${wanted}".` })
      }
      const introspection = runtimes.forId(wanted as RuntimeId).introspection
      return send(res, 200, await discover(introspection.plugins, repositoryPath))
    }

    if (route('GET', /^\/api\/connectors$/, url, method)) {
      const repositoryPath = url.searchParams.get('repositoryPath')
      if (!repositoryPath) return send(res, 400, { error: 'repositoryPath is required.' })
      const wanted = url.searchParams.get('runtime') ?? DEFAULT_RUNTIME
      if (!(RUNTIME_IDS as readonly string[]).includes(wanted)) {
        return send(res, 400, { error: `Unsupported runtime "${wanted}".` })
      }
      const introspection = runtimes.forId(wanted as RuntimeId).introspection
      return send(res, 200, await discover(introspection.connectors, repositoryPath))
    }

    if (route('GET', /^\/api\/models$/, url, method)) {
      const repositoryPath = url.searchParams.get('repositoryPath')
      if (!repositoryPath) return send(res, 400, { error: 'repositoryPath is required.' })
      const wanted = url.searchParams.get('runtime') ?? DEFAULT_RUNTIME
      if (!(RUNTIME_IDS as readonly string[]).includes(wanted)) {
        return send(res, 400, { error: `Unsupported runtime "${wanted}".` })
      }
      const models = await runtimes.forId(wanted as RuntimeId).introspection.models(repositoryPath)
      return send(res, 200, models)
    }

    // --- plugin callbacks (HMAC-signed by the deployed plugin) -------------
    const owner = route('GET', /^\/api\/plugin\/session\/(.+)$/, url, method)
    if (owner) {
      if (!pluginAuthorised(req, method, req.url ?? '', ''))
        return send(res, 401, { error: 'Invalid plugin signature.' })
      const found = orchestrator.ownerOf(decodeURIComponent(owner[1]), String(req.headers['x-ct-binding']))
      return send(res, found ? 200 : 404, found ?? { error: 'Unknown session.' })
    }

    if (route('POST', /^\/api\/plugin\/event$/, url, method)) {
      const raw = await readRaw(req)
      if (!pluginAuthorised(req, method, req.url ?? '', raw))
        return send(res, 401, { error: 'Invalid plugin signature.' })
      const payload = parseJson(raw) as Record<string, unknown>
      if (payload.bindingId !== req.headers['x-ct-binding']) {
        return send(res, 401, { error: 'Binding mismatch.' })
      }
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
        String(req.headers['x-ct-binding']),
      )
      return send(res, 202, { accepted: true })
    }

    if (route('POST', /^\/api\/plugin\/events$/, url, method)) {
      const raw = await readRaw(req)
      if (!pluginAuthorised(req, method, req.url ?? '', raw))
        return send(res, 401, { error: 'Invalid plugin signature.' })
      if (!inspector) {
        return send(res, 503, { error: 'Trace capture needs the SQLite store; run `pnpm migrate:sqlite`.' })
      }
      const bindingId = String(req.headers['x-ct-binding'])
      const parsed = traceBatch.safeParse(parseJson(raw))
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        return send(res, 400, {
          error: `Invalid batch: ${issue.path.join('.')} ${issue.message}`.trim(),
          maxEvents: MAX_BATCH_EVENTS,
        })
      }
      const result = inspector.trace.ingest(bindingId, parsed.data)
      if (result.crossBinding > 0) {
        await store.update((state) => {
          appendAudit(state, {
            actor: 'plugin',
            kind: 'alert',
            title: 'Trace events refused: session belongs to another binding',
            detail: `${result.crossBinding} event(s) from producer ${parsed.data.producerId} named a session owned by a different binding.`,
            bindingId,
            runId: null,
            stage: null,
            policyVersion: null,
            ruleId: 'TRACE-CROSS-BINDING',
          })
        })
      }
      // Acknowledged only now: every accepted event has been committed.
      return send(res, 200, { receipts: result.receipts })
    }

    // --- identity, tokens, audit integrity -----------------------------------
    if (route('GET', /^\/api\/me$/, url, method)) return send(res, 200, principal)

    if (route('GET', /^\/api\/audit\/verify$/, url, method)) {
      if (!auditRepo) return send(res, 200, verifyAuditChain(store.get().audit))
      const range = {
        fromSeq: url.searchParams.has('fromSeq')
          ? pageParam(url, 'fromSeq', 0, Number.MAX_SAFE_INTEGER)
          : undefined,
        toSeq: url.searchParams.has('toSeq')
          ? pageParam(url, 'toSeq', 0, Number.MAX_SAFE_INTEGER)
          : undefined,
      }
      return send(res, 200, auditRepo.verify(range))
    }

    if (route('GET', /^\/api\/tokens$/, url, method)) return send(res, 200, auth.list())

    if (route('POST', /^\/api\/tokens$/, url, method)) {
      const { name, role, expiresInDays } = parseBody(createTokenBody, await readBody(req))
      const created = await auth.createToken(name, role, expiresInDays)
      await store.update((state) => {
        appendAudit(state, {
          actor,
          kind: 'system',
          title: `API token created for ${name} (${role})`,
          detail: `${created.record.id}, ${created.record.expiresAt ? `expires ${created.record.expiresAt}` : 'no expiry'}`,
          bindingId: null,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: null,
        })
      })
      // The plaintext token is shown exactly once.
      return send(res, 201, { ...created.record, token: created.token })
    }

    const tokenRevoke = route('DELETE', /^\/api\/tokens\/([^/]+)$/, url, method)
    if (tokenRevoke) {
      if (!(await auth.revokeToken(tokenRevoke[1]))) return send(res, 404, { error: 'Unknown token.' })
      await store.update((state) => {
        appendAudit(state, {
          actor,
          kind: 'revocation',
          title: 'API token revoked',
          detail: tokenRevoke[1],
          bindingId: null,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: null,
        })
      })
      return send(res, 200, { revoked: tokenRevoke[1] })
    }

    // --- bindings ---------------------------------------------------------
    if (route('POST', /^\/api\/bindings$/, url, method)) {
      const { repositoryPath, repositoryName, runtime } = parseBody(createBindingBody, await readBody(req))
      const existing = store.read((state) =>
        structuredClone(state.bindings.find((binding) => binding.repositoryPath === repositoryPath)),
      )
      if (existing) return send(res, 200, existing)
      return send(res, 201, await createBinding(repositoryPath, repositoryName, runtime))
    }

    const update = route('PUT', /^\/api\/bindings\/([^/]+)$/, url, method)
    if (update) {
      const raw = (await readBody(req)) as Record<string, unknown>
      const payload = { ...raw, ...parseBody(bindingPatch, raw) }
      const result = await store.update((state) => {
        const binding = state.bindings.find((entry) => entry.id === update[1])
        if (!binding) throw new NotFound('Binding not found.')
        if (binding.status === 'revoked') throw new Error('A revoked binding cannot be edited.')
        if (payload.agents) {
          const agents = payload.agents as Binding['agents']
          const revoked = new Set((binding.revokedSkills ?? []).map((entry) => entry.id))
          const blocked = agents.flatMap((agent) => agent.skills).find((id) => revoked.has(id))
          if (blocked) throw new Error(`Skill "${blocked}" is revoked and cannot be selected.`)
          binding.agents = agents
          syncInstructionVersions(binding, who)
        }
        if (payload.runtime && payload.runtime !== (binding.runtime ?? DEFAULT_RUNTIME)) {
          if (binding.status !== 'draft') {
            throw new Error('A published binding cannot change runtime; create a new binding for it.')
          }
          binding.runtime = payload.runtime
        }
        if (payload.requiredGuarantees) {
          binding.requiredGuarantees = [...new Set(payload.requiredGuarantees as GuaranteeId[])]
        }
        if (payload.baseline) binding.baseline = payload.baseline as Binding['baseline']
        if (payload.commandOutputFolders) {
          const folders = [...new Set(payload.commandOutputFolders as string[])]
          binding.commandOutputFolders = folders.length > 0 ? folders : undefined
        }
        if (payload.governance) binding.governance = payload.governance as Binding['governance']
        if (payload.offline) binding.offline = payload.offline as Binding['offline']
        if (payload.pipeline) binding.pipeline = payload.pipeline as Binding['pipeline']
        if (payload.budgets) binding.budgets = payload.budgets as Binding['budgets']
        if (raw.reviewPolicy) binding.reviewPolicy = parseReviewPolicy(raw.reviewPolicy)
        if (raw.mcpAccess) binding.mcpAccess = parseMcpAccess(raw.mcpAccess)
        if (raw.pluginAccess) binding.pluginAccess = parsePluginAccess(raw.pluginAccess)
        if ('defaultModel' in raw) binding.defaultModel = payload.defaultModel as string | null
        binding.updatedAt = new Date().toISOString()
        return binding
      })
      return send(res, 200, result)
    }

    const publishedConfig = route('GET', /^\/api\/bindings\/([^/]+)\/published-config$/, url, method)
    if (publishedConfig) {
      const binding = findBinding(publishedConfig[1])
      const config = binding.lastDeployment?.config
      return send(
        res,
        200,
        config
          ? { available: true, policyVersion: binding.lastDeployment!.policyVersion, config }
          : { available: false },
      )
    }

    const discard = route('POST', /^\/api\/bindings\/([^/]+)\/discard-draft$/, url, method)
    if (discard) {
      const current = findBinding(discard[1])
      if (current.status === 'revoked') {
        return send(res, 409, { error: 'A revoked binding cannot be edited.' })
      }
      if (!current.lastDeployment?.config) {
        return send(res, 409, {
          error:
            'There is no published configuration to go back to. Publish once, then changes can be discarded.',
        })
      }
      const saved = await store.update((state) => {
        const target = state.bindings.find((entry) => entry.id === discard[1])
        if (!target) throw new NotFound('Binding not found.')
        const config = target.lastDeployment?.config
        if (!config) throw new Error('There is no published configuration to go back to.')
        restorePublishedConfig(target, config)
        syncInstructionVersions(target, who)
        target.updatedAt = new Date().toISOString()
        appendAudit(state, {
          actor,
          kind: 'system',
          title: `Unpublished changes discarded for ${target.repositoryName}`,
          detail: `The configuration was put back to policy v${target.lastDeployment!.policyVersion} as published.`,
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

    const publish = route('POST', /^\/api\/bindings\/([^/]+)\/publish$/, url, method)
    if (publish) {
      if (findBinding(publish[1]).status === 'revoked') {
        return send(res, 409, { error: 'A revoked binding cannot be published.' })
      }
      return send(res, 200, await publishBinding(publish[1], actor))
    }

    const probe = route('POST', /^\/api\/bindings\/([^/]+)\/probe$/, url, method)
    if (probe) {
      const request = parseBody(probeBody, await readBody(req))
      return send(
        res,
        200,
        probePolicy(
          {
            binding: findBinding(probe[1]),
            org: settings().orgPolicy,
            emergencyDeny: settings().emergencyDeny,
            towerUrl: TOWER_URL,
          },
          request,
        ),
      )
    }

    // --- access rules: what the editor needs to be honest about a pattern ---------------
    const fileTree = route('GET', /^\/api\/bindings\/([^/]+)\/files$/, url, method)
    if (fileTree) {
      const dir = safeDirectory(url.searchParams.get('dir') ?? '')
      if (dir === null) return send(res, 400, { error: 'That folder is not inside the repository.' })
      const files = await trackedFiles(findBinding(fileTree[1]).repositoryPath)
      if (!files) return send(res, 200, { dir, dirs: [], files: [], truncated: false, unavailable: true })
      return send(res, 200, listDirectory(files, dir))
    }

    const counts = route('POST', /^\/api\/bindings\/([^/]+)\/pattern-counts$/, url, method)
    if (counts) {
      const { patterns } = parseBody(patternCountsBody, await readBody(req))
      const files = await trackedFiles(findBinding(counts[1]).repositoryPath)
      const result: Record<string, { matches: number | null; sample: string[] }> = {}
      for (const pattern of patterns) {
        const rows = checkRules({
          kind: 'edit',
          policy: { default: 'deny', allow: [pattern], deny: [] },
          builtIn: [],
          baseline: [],
          organisation: [],
          files,
        }).rows
        result[pattern] = { matches: rows[0]?.matches ?? null, sample: rows[0]?.sample ?? [] }
      }
      return send(res, 200, result)
    }

    const rulesCheck = route('POST', /^\/api\/bindings\/([^/]+)\/rules-check$/, url, method)
    if (rulesCheck) {
      const { agentId, authority } = parseBody(rulesCheckBody, await readBody(req))
      const target = findBinding(rulesCheck[1])
      const agent = target.agents.find((entry) => entry.id === agentId)
      if (!agent) return send(res, 400, { error: 'Unknown agent.' })
      const rules = authority ?? agent.authority
      const org = settings().orgPolicy
      const baseline = target.baseline
      const files = await trackedFiles(target.repositoryPath)
      const unique = (items: string[]) => [...new Set(items)]
      const readWithLayers = {
        ...rules.read,
        deny: unique([...rules.read.deny, ...(baseline?.denyRead ?? []), ...(org?.denyRead ?? [])]),
      }
      const check = (kind: 'read' | 'edit' | 'bash' | 'webfetch', builtIn: string[]) =>
        checkRules({
          kind,
          policy: rules[kind],
          builtIn,
          baseline:
            kind === 'read'
              ? (baseline?.denyRead ?? [])
              : kind === 'edit'
                ? (baseline?.denyEdit ?? [])
                : kind === 'bash'
                  ? (baseline?.denyCommands ?? [])
                  : [],
          organisation:
            kind === 'read'
              ? (org?.denyRead ?? [])
              : kind === 'edit'
                ? (org?.denyEdit ?? [])
                : kind === 'bash'
                  ? (org?.denyCommands ?? [])
                  : [],
          files,
          readPolicy: kind === 'edit' ? readWithLayers : undefined,
        })
      return send(res, 200, {
        read: check('read', HARD_DENY_READ),
        edit: check('edit', HARD_DENY_EDIT),
        bash: check('bash', HARD_DENY_BASH),
        webfetch: check('webfetch', []),
      })
    }

    // How a session a person starts in this repository would be launched now (Codex trust included).
    const launchNow = route('GET', /^\/api\/bindings\/([^/]+)\/launch$/, url, method)
    if (launchNow) {
      const target = findBinding(launchNow[1])
      const context = await runtimes
        .forBinding(target)
        .introspection.launchContext(target.repositoryPath, 'manual')
        .catch(() => null)
      return send(res, 200, { launch: context })
    }

    const policyStatus = route('GET', /^\/api\/bindings\/([^/]+)\/policy-status$/, url, method)
    if (policyStatus) {
      const target = findBinding(policyStatus[1])
      return send(
        res,
        200,
        policyFileStatus(
          await runtimes.forBinding(target).materializer.readPolicy(target.repositoryPath),
          auth.pluginSecret(target.id),
        ),
      )
    }

    const history = route('GET', /^\/api\/bindings\/([^/]+)\/instructions\/([^/]+)$/, url, method)
    if (history) {
      const versions = (findBinding(history[1]).instructionVersions ?? []).filter(
        (entry) => entry.agentId === history[2],
      )
      return send(res, 200, versions)
    }

    const memoryNeedsSqlite = 'Repo memory needs the SQLite store; run `pnpm migrate:sqlite`.'
    const memoryList = route('GET', /^\/api\/bindings\/([^/]+)\/memory$/, url, method)
    if (memoryList) {
      if (!inspector) return send(res, 503, { error: memoryNeedsSqlite })
      return send(res, 200, {
        entries: inspector.memory.list(memoryList[1]),
        counts: inspector.memory.counts(memoryList[1]),
      })
    }

    const memorySummary = route('GET', /^\/api\/memory\/summary$/, url, method)
    if (memorySummary) {
      if (!inspector) return send(res, 503, { error: memoryNeedsSqlite })
      return send(res, 200, inspector.memory.summary())
    }

    const memorySeed = route('POST', /^\/api\/bindings\/([^/]+)\/memory\/seed$/, url, method)
    if (memorySeed) {
      if (!inspector) return send(res, 503, { error: memoryNeedsSqlite })
      const target = bindingById(memorySeed[1])
      if (!target) return send(res, 404, { error: 'Binding not found.' })
      const found = await seedProposals(target.repositoryPath)
      const created = inspector.memory.propose(
        target.id,
        found.map((item) => ({ kind: item.kind, content: item.content, evidenceRef: item.evidenceRef })),
      )
      return send(res, 200, { found: found.length, proposed: created.length })
    }

    const memorySync = route('POST', /^\/api\/bindings\/([^/]+)\/memory\/sync$/, url, method)
    if (memorySync) {
      if (!inspector) return send(res, 503, { error: memoryNeedsSqlite })
      const target = bindingById(memorySync[1])
      if (!target) return send(res, 404, { error: 'Binding not found.' })
      try {
        const written = await syncMemoryFile(
          target.repositoryPath,
          target.runtime,
          inspector.memory.approved(target.id),
        )
        await store.update((state) => {
          appendAudit(state, {
            actor,
            kind: 'system',
            title: `Repo memory written to ${written.file}`,
            detail: `${written.entries} approved entr${written.entries === 1 ? 'y' : 'ies'}, ${written.changed ? 'file updated' : 'file already current'}.`,
            bindingId: target.id,
            runId: null,
            stage: null,
            policyVersion: null,
            ruleId: null,
          })
        })
        return send(res, 200, written)
      } catch (error) {
        return send(res, 409, {
          error: error instanceof Error ? error.message : 'Could not write the memory file.',
        })
      }
    }

    const memoryDecide = route(
      'POST',
      /^\/api\/bindings\/([^/]+)\/memory\/([^/]+)\/(approve|reject)$/,
      url,
      method,
    )
    if (memoryDecide) {
      if (!inspector) return send(res, 503, { error: memoryNeedsSqlite })
      const entry = inspector.memory.decide(
        memoryDecide[1],
        memoryDecide[2],
        memoryDecide[3] === 'approve' ? 'approved' : 'rejected',
        actor,
      )
      if (!entry) return send(res, 404, { error: 'Memory entry not found.' })
      await store.update((state) => {
        appendAudit(state, {
          actor,
          kind: 'approval',
          title: `Repo memory ${entry.status}`,
          detail: `${entry.kind}: ${entry.content.slice(0, 120)}`,
          bindingId: entry.bindingId,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: null,
        })
      })
      return send(res, 200, entry)
    }

    const memoryDelete = route('DELETE', /^\/api\/bindings\/([^/]+)\/memory\/([^/]+)$/, url, method)
    if (memoryDelete) {
      if (!inspector) return send(res, 503, { error: memoryNeedsSqlite })
      return inspector.memory.remove(memoryDelete[1], memoryDelete[2])
        ? send(res, 200, { ok: true })
        : send(res, 404, { error: 'Memory entry not found.' })
    }

    const approve = route('POST', /^\/api\/bindings\/([^/]+)\/instructions\/([^/]+)\/approve$/, url, method)
    if (approve) {
      const saved = await store.update((state) => {
        const target = state.bindings.find((entry) => entry.id === approve[1])
        if (!target) throw new NotFound('Binding not found.')
        const version = approveInstruction(target, approve[2], who)
        target.updatedAt = new Date().toISOString()
        appendAudit(state, {
          actor,
          kind: 'approval',
          title: `Instruction for ${approve[2]} approved (v${version.version})`,
          detail: `${target.repositoryName}: hash ${version.hash.slice(0, 12)}, written by ${version.createdBy}.`,
          bindingId: target.id,
          runId: null,
          stage: null,
          policyVersion: target.policyVersion,
          ruleId: null,
        })
        return withoutPromptBodies(target)
      })
      return send(res, 200, saved)
    }

    const skillRevoke = route('POST', /^\/api\/bindings\/([^/]+)\/skills\/([^/]+)\/revoke$/, url, method)
    if (skillRevoke) {
      const [, id, skillId] = skillRevoke
      if (!SKILL_ID.test(skillId)) return send(res, 400, { error: 'Invalid skill id.' })
      const { reason } = parseBody(revokeBody, await readBody(req))
      const binding = findBinding(id)
      if (binding.status === 'revoked') return send(res, 409, { error: 'The binding is already revoked.' })
      await store.update((state) => {
        const target = state.bindings.find((entry) => entry.id === id)
        if (!target) throw new NotFound('Binding not found.')
        target.revokedSkills = (target.revokedSkills ?? []).filter((entry) => entry.id !== skillId)
        target.revokedSkills.push({ id: skillId, reason, at: new Date().toISOString() })
        for (const agent of target.agents) agent.skills = agent.skills.filter((entry) => entry !== skillId)
        target.updatedAt = new Date().toISOString()
        appendAudit(state, {
          actor,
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
      if (binding.status !== 'published') return send(res, 200, findBinding(id))
      // Redeploy what is already published, minus this skill. Unpublished edits stay unpublished.
      try {
        const saved = await publishBinding(id, actor, 'enforced')
        if (saved.lastDeployment && !saved.lastDeployment.verification.ok) {
          return send(res, 502, {
            error: `Skill ${skillId} was revoked and redeployed, but verification reported problems: ${saved.lastDeployment.verification.problems.join(' | ')}`,
          })
        }
        return send(res, 200, saved)
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        await store.update((state) => {
          const target = state.bindings.find((entry) => entry.id === id)
          if (!target) return
          appendAudit(state, {
            actor,
            kind: 'system',
            title: `Revocation of ${skillId} is recorded but not enforced`,
            detail,
            bindingId: target.id,
            runId: null,
            stage: null,
            policyVersion: target.policyVersion,
            ruleId: 'SKILL-REVOKED',
          })
        })
        return send(res, 502, {
          error: `Skill ${skillId} is recorded as revoked, but the repository could not be updated, so it is not enforced yet: ${detail}`,
        })
      }
    }

    const skillRestore = route('POST', /^\/api\/bindings\/([^/]+)\/skills\/([^/]+)\/restore$/, url, method)
    if (skillRestore) {
      const [, id, skillId] = skillRestore
      const { reason } = parseBody(reasonBody, await readBody(req))
      const saved = await store.update((state) => {
        const target = state.bindings.find((entry) => entry.id === id)
        if (!target) throw new NotFound('Binding not found.')
        if (!(target.revokedSkills ?? []).some((entry) => entry.id === skillId)) {
          throw new Error('That skill is not revoked.')
        }
        target.revokedSkills = target.revokedSkills.filter((entry) => entry.id !== skillId)
        target.updatedAt = new Date().toISOString()
        appendAudit(state, {
          actor,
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
      const { reason } = parseBody(revokeBody, await readBody(req))
      const binding = findBinding(revoke[1])
      await runtimes
        .forBinding(binding)
        .materializer.revoke(binding, TOWER_URL, auth.pluginSecret(binding.id))
      const saved = await store.update((state) => {
        const target = state.bindings.find((entry) => entry.id === binding.id)
        if (!target) throw new NotFound('Binding not found.')
        target.status = 'revoked'
        target.revocation = { reason, at: new Date().toISOString() }
        target.updatedAt = target.revocation.at
        appendAudit(state, {
          actor,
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
        if (run.bindingId === binding.id && isActiveRun(run)) {
          await orchestrator.cancel(run.id, `Binding revoked: ${reason}`, actor)
        }
      }
      await runtimes.forBinding(binding).driver.release(binding.repositoryPath)
      return send(res, 200, saved)
    }

    // --- multi-repository rollout ---------------------------------------------------
    if (route('GET', /^\/api\/rollout$/, url, method)) {
      const state = store.get()
      return send(res, 200, findStale(state.bindings, orgPolicyHash(state.settings.orgPolicy)))
    }

    if (route('POST', /^\/api\/rollout$/, url, method)) {
      const { bindingIds } = parseBody(rolloutBody, await readBody(req))
      const state = store.get()
      const stale = findStale(state.bindings, orgPolicyHash(state.settings.orgPolicy))
      const wanted = bindingIds ? stale.filter((entry) => bindingIds.includes(entry.bindingId)) : stale
      const outcomes = await rollout(
        wanted.map((entry) => ({ id: entry.bindingId, repositoryName: entry.repositoryName })),
        (bindingId) => publishBinding(bindingId, actor, 'enforced'),
      )
      return send(res, 200, outcomes)
    }

    // --- notification webhooks (admin only: Slack URLs are bearer secrets) -----------
    if (route('GET', /^\/api\/webhooks$/, url, method)) {
      return send(res, 200, {
        webhooks: (settings().webhooks ?? []).map(redactHook),
        recent: deliveryLog,
      })
    }

    if (route('POST', /^\/api\/webhooks$/, url, method)) {
      const parsed = parseBody(webhookBody, await readBody(req))
      const problem = await checkWebhookUrl(parsed.url, { allowPrivate: allowPrivateHooks })
      if (problem) return send(res, 400, { error: problem })
      const hook: Webhook = {
        id: `wh_${randomUUID().slice(0, 8)}`,
        ...parsed,
        createdAt: new Date().toISOString(),
        createdBy: actor,
      }
      await store.update((state) => {
        state.settings.webhooks = [...(state.settings.webhooks ?? []), hook]
        appendAudit(state, {
          actor,
          kind: 'system',
          title: `Notification webhook added (${redactHook(hook).host})`,
          detail: `${hook.format}, ${hook.events.length ? hook.events.join(', ') : 'all events'}`,
          bindingId: null,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: null,
        })
      })
      return send(res, 201, redactHook(hook))
    }

    const hookTest = route('POST', /^\/api\/webhooks\/([^/]+)\/test$/, url, method)
    if (hookTest) {
      const hook = (settings().webhooks ?? []).find((entry) => entry.id === hookTest[1])
      if (!hook) return send(res, 404, { error: 'Unknown webhook.' })
      const result = await deliver(
        hook,
        {
          event: 'run.finished',
          at: new Date().toISOString(),
          title: 'Test notification from the Control Tower',
          detail: `Sent by ${actor}. If you can read this, the webhook works.`,
          runId: null,
          bindingId: null,
          ruleId: null,
        },
        { allowPrivate: allowPrivateHooks, towerUrl: process.env.CT_PUBLIC_URL, retries: 0 },
      )
      return send(res, 200, result)
    }

    const hookRemove = route('DELETE', /^\/api\/webhooks\/([^/]+)$/, url, method)
    if (hookRemove) {
      const existing = (settings().webhooks ?? []).find((entry) => entry.id === hookRemove[1])
      if (!existing) return send(res, 404, { error: 'Unknown webhook.' })
      await store.update((state) => {
        state.settings.webhooks = (state.settings.webhooks ?? []).filter(
          (entry) => entry.id !== hookRemove[1],
        )
        appendAudit(state, {
          actor,
          kind: 'system',
          title: `Notification webhook removed (${redactHook(existing).host})`,
          detail: '',
          bindingId: null,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: null,
        })
      })
      return send(res, 200, { removed: hookRemove[1] })
    }

    // --- governance templates --------------------------------------------------
    if (route('GET', /^\/api\/templates$/, url, method)) return send(res, 200, TEMPLATES)

    const applyTpl = route('POST', /^\/api\/bindings\/([^/]+)\/apply-template$/, url, method)
    if (applyTpl) {
      const { template, params } = parseBody(applyTemplateBody, await readBody(req))
      const known = TEMPLATES.find((entry) => entry.id === template)
      if (!known) return send(res, 400, { error: 'Unknown template.' })
      const saved = await store.update((state) => {
        const target = state.bindings.find((entry) => entry.id === applyTpl[1])
        if (!target) throw new NotFound('Binding not found.')
        if (target.status === 'revoked') throw new Error('A revoked binding cannot be edited.')
        const result = applyTemplate(target, template, { ...known.defaults, ...params })
        const revoked = new Set((target.revokedSkills ?? []).map((entry) => entry.id))
        if (result.agents.some((agent) => agent.skills.some((id) => revoked.has(id)))) {
          throw new Error('A revoked skill is selected; remove it first.')
        }
        target.agents = result.agents
        target.pipeline = result.pipeline
        target.budgets = result.budgets
        target.reviewPolicy = result.reviewPolicy
        target.governance = result.governance
        target.offline = result.offline
        target.commandOutputFolders = result.commandOutputFolders
        target.updatedAt = new Date().toISOString()
        syncInstructionVersions(target, who)
        appendAudit(state, {
          actor,
          kind: 'system',
          title: `Template "${known.name}" applied to ${target.repositoryName}`,
          detail:
            'Authority, enabled stages, budgets, review policy, offline mode and the built-in skills replaced. Publish to enforce.',
          bindingId: target.id,
          runId: null,
          stage: null,
          policyVersion: target.policyVersion,
          ruleId: null,
        })
        return withoutPromptBodies(target)
      })
      return send(res, 200, saved)
    }

    // --- organisation policy ---------------------------------------------------
    if (route('GET', /^\/api\/org-policy$/, url, method)) {
      return send(res, 200, settings().orgPolicy ?? EMPTY_ORG_POLICY)
    }

    // Claude Code managed settings carrying the organisation's denies, for administrators to install.
    if (route('GET', /^\/api\/org-policy\/claude-managed-settings$/, url, method)) {
      return send(res, 200, managedSettingsFor(settings().orgPolicy))
    }

    if (route('PUT', /^\/api\/org-policy$/, url, method)) {
      const parsed = parseBody(orgPolicyBody, await readBody(req))
      await store.update((state) => {
        state.settings.orgPolicy = { ...parsed, updatedAt: new Date().toISOString(), updatedBy: actor }
        appendAudit(state, {
          actor,
          kind: 'system',
          title: 'Organisation policy updated',
          detail: `deny read ${parsed.denyRead.length}, edit ${parsed.denyEdit.length}, commands ${parsed.denyCommands.length}; ${parsed.allowedHosts.length ? `network limited to ${parsed.allowedHosts.join(', ')}` : 'network unrestricted'}. Repositories apply it at their next publish.`,
          bindingId: null,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: 'ORG-POLICY',
        })
      })
      return send(res, 200, settings().orgPolicy)
    }

    // --- reversible revocation: request, then a different admin approves -----------
    const reinstateRequest = route('POST', /^\/api\/bindings\/([^/]+)\/reinstate\/request$/, url, method)
    if (reinstateRequest) {
      const { reason } = parseBody(reasonBody, await readBody(req))
      const saved = await store.update((state) => {
        const target = state.bindings.find((entry) => entry.id === reinstateRequest[1])
        if (!target) throw new NotFound('Binding not found.')
        requestReinstatement(target, who, reason)
        appendAudit(state, {
          actor,
          kind: 'review',
          title: `Reinstatement requested for ${target.repositoryName}`,
          detail: reason,
          bindingId: target.id,
          runId: null,
          stage: null,
          policyVersion: target.policyVersion,
          ruleId: 'REINSTATE-REQUESTED',
        })
        return withoutPromptBodies(target)
      })
      return send(res, 200, saved)
    }

    const reinstateApprove = route('POST', /^\/api\/bindings\/([^/]+)\/reinstate\/approve$/, url, method)
    if (reinstateApprove) {
      const { reason } = parseBody(reasonBody, await readBody(req))
      const saved = await store.update((state) => {
        const target = state.bindings.find((entry) => entry.id === reinstateApprove[1])
        if (!target) throw new NotFound('Binding not found.')
        const approval = approveReinstatement(target, who, auth.adminCount())
        appendAudit(state, {
          actor,
          kind: 'approval',
          title: `Reinstatement approved for ${target.repositoryName}`,
          detail: `${reason}${approval.selfApproved ? ' (self-approved: the only admin)' : ''} It stays draft and unenforced until it is published again.`,
          bindingId: target.id,
          runId: null,
          stage: null,
          policyVersion: target.policyVersion,
          ruleId: 'REINSTATE-APPROVED',
        })
        return withoutPromptBodies(target)
      })
      return send(res, 200, saved)
    }

    const reinstateCancel = route('DELETE', /^\/api\/bindings\/([^/]+)\/reinstate$/, url, method)
    if (reinstateCancel) {
      const saved = await store.update((state) => {
        const target = state.bindings.find((entry) => entry.id === reinstateCancel[1])
        if (!target) throw new NotFound('Binding not found.')
        cancelReinstatement(target)
        appendAudit(state, {
          actor,
          kind: 'system',
          title: `Reinstatement request withdrawn for ${target.repositoryName}`,
          detail: '',
          bindingId: target.id,
          runId: null,
          stage: null,
          policyVersion: target.policyVersion,
          ruleId: null,
        })
        return withoutPromptBodies(target)
      })
      return send(res, 200, saved)
    }

    // --- organisation-wide emergency deny ------------------------------------------
    if (route('POST', /^\/api\/emergency\/deny$/, url, method)) {
      const parsed = parseBody(emergencyDenyBody, await readBody(req))
      const at = new Date().toISOString()
      await store.update((state) => {
        state.settings.emergencyDeny = { reason: parsed.reason, at, by: actor }
        appendAudit(state, {
          actor,
          kind: 'revocation',
          title: 'EMERGENCY DENY: all governed agents stopped',
          detail: parsed.reason,
          bindingId: null,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: 'ORG-DENY',
        })
      })
      // Stop the work first, then push the flag so every repository refuses the next tool call.
      for (const run of store.get().runs) {
        if (isActiveRun(run)) {
          await orchestrator.cancel(run.id, `Emergency deny: ${parsed.reason}`, actor)
        }
      }
      await renewPolicies(true)
      return send(res, 200, settings().emergencyDeny)
    }

    if (route('POST', /^\/api\/emergency\/lift$/, url, method)) {
      const { reason } = parseBody(reasonBody, await readBody(req))
      if (!settings().emergencyDeny) return send(res, 409, { error: 'No emergency deny is in force.' })
      await store.update((state) => {
        state.settings.emergencyDeny = null
        appendAudit(state, {
          actor,
          kind: 'approval',
          title: 'Emergency deny lifted',
          detail: reason,
          bindingId: null,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: 'ORG-DENY-LIFTED',
        })
      })
      await renewPolicies(true)
      return send(res, 200, { lifted: true })
    }

    // --- runs -------------------------------------------------------------
    if (route('POST', /^\/api\/runs$/, url, method)) {
      const { bindingId, task, scope, queue } = parseBody(startRunBody, await readBody(req))
      const outcome = await requestRun(
        { bindingId, task, scope, source: 'manual', triggerId: null, requestedBy: actor },
        queue === true,
      )
      return 'run' in outcome ? send(res, 201, outcome.run) : send(res, 202, { queued: outcome.queued })
    }

    const siblingsOf = (binding: Binding) =>
      store.read((state) =>
        structuredClone(
          state.bindings.filter((entry) => resolve(entry.repositoryPath) === resolve(binding.repositoryPath)),
        ),
      )

    const coverage = route('GET', /^\/api\/bindings\/([^/]+)\/runtime-coverage$/, url, method)
    if (coverage) {
      const binding = findBinding(coverage[1])
      return send(res, 200, {
        reference: { bindingId: binding.id, runtime: runtimeOf(binding), sharedHash: sharedHash(binding) },
        runtimes: coverageFor(siblingsOf(binding), binding),
      })
    }

    const replicate = route('POST', /^\/api\/bindings\/([^/]+)\/replicate$/, url, method)
    if (replicate) {
      const { runtimes: wanted, sync } = parseBody(replicateBody, await readBody(req))
      const source = findBinding(replicate[1])
      if (source.status === 'revoked') return send(res, 409, { error: 'A revoked binding cannot be copied.' })
      const own = runtimeOf(source)
      const targets = (wanted ?? RUNTIME_IDS).filter((runtime) => runtime !== own)
      const results: { runtime: RuntimeId; bindingId: string; outcome: 'created' | 'synced' | 'unchanged' }[] = []
      for (const runtime of targets) {
        const existing = siblingsOf(source).find((entry) => runtimeOf(entry) === runtime && entry.status !== 'revoked')
        if (existing && !sync) {
          results.push({ runtime, bindingId: existing.id, outcome: 'unchanged' })
          continue
        }
        const target = existing ?? (await createBinding(source.repositoryPath, source.repositoryName, runtime))
        await store.update((state) => {
          const live = state.bindings.find((entry) => entry.id === target.id)
          const from = state.bindings.find((entry) => entry.id === source.id)
          if (!live || !from) throw new NotFound('Binding not found.')
          copySharedConfig(from, live)
          syncInstructionVersions(live, who)
          appendAudit(state, {
            actor,
            kind: 'system',
            title: `Workflow copied from ${own} to ${runtime} for ${live.repositoryName}`,
            detail: 'Stages, file rules, review gates and budgets copied. Models, MCP grants and plugins are not shared. Publish to enforce.',
            bindingId: live.id,
            runId: null,
            stage: null,
            policyVersion: live.policyVersion,
            ruleId: null,
          })
        })
        results.push({ runtime, bindingId: target.id, outcome: existing ? 'synced' : 'created' })
      }
      const fresh = findBinding(source.id)
      return send(res, 200, {
        results,
        runtimes: coverageFor(siblingsOf(fresh), fresh),
      })
    }

    const scopePreview = route('GET', /^\/api\/bindings\/([^/]+)\/scope-preview$/, url, method)
    if (scopePreview) {
      const binding = findBinding(scopePreview[1])
      const task = url.searchParams.get('task') ?? ''
      const scope = url.searchParams.get('scope')
      const override = scope === 'analysis' || scope === 'plan' || scope === 'change' ? scope : undefined
      return send(res, 200, {
        policyVersion: binding.policyVersion,
        scope: resolveRunScope(publishedBinding(binding), task, override),
      })
    }

    const testHistory = route('GET', /^\/api\/bindings\/([^/]+)\/test-history$/, url, method)
    if (testHistory) {
      const binding = findBinding(testHistory[1])
      const window = pageParam(url, 'runs', 30, 200) || 30
      // Newest first, as the runs are stored.
      const runIds = store.read((state) =>
        state.runs
          .filter((run) => run.bindingId === binding.id)
          .slice(0, window)
          .map((run) => run.id),
      )
      if (!kit) return send(res, 200, { ...summarizeTestHistory([], runIds), available: false })
      return send(res, 200, {
        ...summarizeTestHistory(kit.repo.resultsForRuns(runIds), runIds),
        clusters: kit.repo.failureClusters(binding.id),
      })
    }

    // --- Triggers and the run queue -------------------------------------------------
    if (route('GET', /^\/api\/triggers$/, url, method)) {
      const bindingId = url.searchParams.get('bindingId')
      const mine = (entry: { bindingId: string }) => !bindingId || entry.bindingId === bindingId
      return send(
        res,
        200,
        store.read((state) => ({
          triggers: (state.settings.triggers ?? []).filter(mine).map(publicTrigger),
          queue: (state.settings.runQueue ?? []).filter(mine),
        })),
      )
    }

    if (route('POST', /^\/api\/triggers$/, url, method)) {
      const body = parseBody(createTriggerBody, await readBody(req))
      const binding = findBinding(body.bindingId)
      if (body.kind === 'schedule' && placeholdersOf(body.task).length > 0)
        throw new BadRequest('A scheduled task cannot have {{placeholders}}: nothing would fill them.')
      const secret = body.kind === 'webhook' ? newTriggerToken() : null
      const trigger: RunTrigger = {
        id: newTriggerId(),
        bindingId: binding.id,
        name: body.name,
        kind: body.kind,
        task: body.task,
        ...(body.scope ? { scope: body.scope } : {}),
        enabled: true,
        ...(body.kind === 'schedule' && body.schedule
          ? { schedule: body.schedule, nextRunAt: nextOccurrence(body.schedule, new Date()).toISOString() }
          : {}),
        ...(secret ? { tokenHash: secret.tokenHash } : {}),
        createdAt: new Date().toISOString(),
        createdBy: actor,
        last: null,
      }
      await store.update((state) => {
        ;(state.settings.triggers ??= []).push(trigger)
        appendAudit(state, {
          actor,
          kind: 'system',
          title: `Run trigger created: ${trigger.name} (${trigger.kind})`,
          detail: trigger.task,
          bindingId: binding.id,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: null,
        })
      })
      return send(res, 201, { trigger: publicTrigger(trigger), ...(secret ? { token: secret.token } : {}) })
    }

    const triggerUpdate = route('PUT', /^\/api\/triggers\/([^/]+)$/, url, method)
    if (triggerUpdate) {
      const changes = parseBody(updateTriggerBody, await readBody(req))
      const updated = await store.update((state) => {
        const target = (state.settings.triggers ?? []).find((entry) => entry.id === triggerUpdate[1])
        if (!target) throw new NotFound('Trigger not found.')
        const task = changes.task ?? target.task
        if (target.kind === 'schedule' && placeholdersOf(task).length > 0)
          throw new BadRequest('A scheduled task cannot have {{placeholders}}: nothing would fill them.')
        if (changes.name !== undefined) target.name = changes.name
        target.task = task
        if (changes.scope === null) delete target.scope
        else if (changes.scope) target.scope = changes.scope
        if (changes.enabled !== undefined) target.enabled = changes.enabled
        if (target.kind === 'schedule') {
          if (changes.schedule) target.schedule = changes.schedule
          // An edited or re-enabled schedule counts from now, never from a time already past.
          if (target.schedule) target.nextRunAt = nextOccurrence(target.schedule, new Date()).toISOString()
        }
        appendAudit(state, {
          actor,
          kind: 'system',
          title: `Run trigger ${changes.enabled === false ? 'disabled' : changes.enabled === true ? 'enabled' : 'changed'}: ${target.name}`,
          detail: target.task,
          bindingId: target.bindingId,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: null,
        })
        return publicTrigger(structuredClone(target))
      })
      return send(res, 200, updated)
    }

    const triggerRemove = route('DELETE', /^\/api\/triggers\/([^/]+)$/, url, method)
    if (triggerRemove) {
      await store.update((state) => {
        const target = (state.settings.triggers ?? []).find((entry) => entry.id === triggerRemove[1])
        if (!target) throw new NotFound('Trigger not found.')
        state.settings.triggers = (state.settings.triggers ?? []).filter((entry) => entry.id !== target.id)
        state.settings.runQueue = (state.settings.runQueue ?? []).filter(
          (entry) => entry.triggerId !== target.id,
        )
        appendAudit(state, {
          actor,
          kind: 'system',
          title: `Run trigger removed: ${target.name}`,
          detail: target.id,
          bindingId: target.bindingId,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: null,
        })
      })
      return send(res, 200, { removed: triggerRemove[1] })
    }

    const triggerToken = route('POST', /^\/api\/triggers\/([^/]+)\/token$/, url, method)
    if (triggerToken) {
      const secret = newTriggerToken()
      await store.update((state) => {
        const target = (state.settings.triggers ?? []).find((entry) => entry.id === triggerToken[1])
        if (!target) throw new NotFound('Trigger not found.')
        if (target.kind !== 'webhook') throw new BadRequest('Only a webhook trigger has a token.')
        target.tokenHash = secret.tokenHash
        appendAudit(state, {
          actor,
          kind: 'system',
          title: `Run trigger token replaced: ${target.name}`,
          detail: 'The previous token no longer works.',
          bindingId: target.bindingId,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: null,
        })
      })
      return send(res, 200, { token: secret.token })
    }

    const triggerFire = route('POST', /^\/api\/triggers\/([^/]+)\/fire$/, url, method)
    if (triggerFire) {
      const { params } = parseBody(fireTriggerBody, await readBody(req))
      const trigger = triggerById(triggerFire[1])
      if (!trigger) throw new NotFound('Trigger not found.')
      if (!trigger.enabled) throw new ControlError('This trigger is disabled.', 409, 'trigger_disabled')
      const outcome = await fireTrigger(trigger, renderTask(trigger.task, params), actor)
      return 'run' in outcome
        ? send(res, 201, { runId: outcome.run.id, status: outcome.run.status })
        : send(res, 202, { queuedId: outcome.queued.id, status: 'queued' })
    }

    const queueRemove = route('DELETE', /^\/api\/queue\/([^/]+)$/, url, method)
    if (queueRemove) {
      await store.update((state) => {
        const target = (state.settings.runQueue ?? []).find((entry) => entry.id === queueRemove[1])
        if (!target) throw new NotFound('Queued run not found.')
        state.settings.runQueue = (state.settings.runQueue ?? []).filter((entry) => entry.id !== target.id)
        appendAudit(state, {
          actor,
          kind: 'system',
          title: 'Queued run removed',
          detail: target.task,
          bindingId: target.bindingId,
          runId: null,
          stage: null,
          policyVersion: null,
          ruleId: null,
        })
      })
      return send(res, 200, { removed: queueRemove[1] })
    }

    // --- Run Inspector reads ---------------------------------------------------------
    const runDetail = route('GET', /^\/api\/runs\/([^/]+)$/, url, method)
    if (runDetail) {
      const run = runById(runDetail[1])
      if (!run) return send(res, 404, { error: 'Run not found.' })
      return send(res, 200, {
        run,
        inspector: inspector !== null,
        events: inspector ? inspector.trace.countForRun(run.id) : null,
        coverage: inspector ? inspector.trace.coverage(run.id) : null,
        storage: store.health(),
      })
    }

    const runSnapshot = route('GET', /^\/api\/runs\/([^/]+)\/snapshot$/, url, method)
    if (runSnapshot) {
      const run = runById(runSnapshot[1])
      if (!run) return send(res, 404, { error: 'Run not found.' })
      // The entries a run was shown, resolved from their ids; an entry deleted since then is reported as missing.
      const memoryOf = (target: typeof run) =>
        target.memory
          ? {
              hash: target.memory.hash,
              entries: inspector?.memory.byIds(target.bindingId, target.memory.ids) ?? [],
              total: target.memory.ids.length,
            }
          : null
      return send(
        res,
        200,
        run.snapshot
          ? { available: true, snapshot: run.snapshot, memory: memoryOf(run) }
          : {
              available: false,
              reason: 'This run predates configuration snapshots; its history was not captured.',
            },
      )
    }

    // Stages chosen, attempts, review rounds, budget events and token usage in one ordered account.
    const runLedger = route('GET', /^\/api\/runs\/([^/]+)\/ledger$/, url, method)
    if (runLedger) {
      const run = runById(runLedger[1])
      if (!run) return send(res, 404, { error: 'Run not found.' })
      return send(res, 200, buildRunLedger(run))
    }

    const runAttempts = route('GET', /^\/api\/runs\/([^/]+)\/attempts$/, url, method)
    if (runAttempts) {
      const run = runById(runAttempts[1])
      if (!run) return send(res, 404, { error: 'Run not found.' })
      return send(res, 200, { attempts: run.attempts ?? [], current: run.stages })
    }

    const runEvents = route('GET', /^\/api\/runs\/([^/]+)\/events$/, url, method)
    if (runEvents) {
      if (!inspector) return send(res, 503, { error: 'Trace capture needs the SQLite store.' })
      if (!store.read((state) => state.runs.some((entry) => entry.id === runEvents[1])))
        return send(res, 404, { error: 'Run not found.' })
      const param = (name: string) => url.searchParams.get(name) ?? undefined
      return send(
        res,
        200,
        inspector.trace.forRun(
          runEvents[1],
          {
            attemptId: param('attemptId'),
            category: param('category') as never,
            status: param('status') as never,
            agentId: param('agentId'),
            tool: param('tool'),
            sessionId: param('sessionId'),
            from: param('from'),
            to: param('to'),
            text: param('text'),
            attention: url.searchParams.get('attention') === '1',
          },
          pageParam(url, 'after', 0, Number.MAX_SAFE_INTEGER),
          pageParam(url, 'limit', 100, 200),
        ),
      )
    }

    const runEvent = route('GET', /^\/api\/runs\/([^/]+)\/events\/([^/]+)$/, url, method)
    if (runEvent) {
      if (!inspector) return send(res, 503, { error: 'Trace capture needs the SQLite store.' })
      const event = inspector.trace.get(decodeURIComponent(runEvent[2]), runEvent[1])
      return event ? send(res, 200, event) : send(res, 404, { error: 'Event not found.' })
    }

    const runSessions = route('GET', /^\/api\/runs\/([^/]+)\/sessions$/, url, method)
    if (runSessions) {
      if (!inspector) return send(res, 503, { error: 'Trace capture needs the SQLite store.' })
      return send(res, 200, { sessions: inspector.links.forRun(runSessions[1]) })
    }

    // Events from sessions no run claims (manual OpenCode sessions), kept apart from governed runs.
    const unresolvedEvents = route('GET', /^\/api\/bindings\/([^/]+)\/unresolved-events$/, url, method)
    if (unresolvedEvents) {
      if (!inspector) return send(res, 503, { error: 'Trace capture needs the SQLite store.' })
      findBinding(unresolvedEvents[1])
      return send(res, 200, {
        events: inspector.trace.unresolvedFor(unresolvedEvents[1], pageParam(url, 'limit', 100, 200)),
      })
    }

    const captureHealth = route('GET', /^\/api\/bindings\/([^/]+)\/capture-health$/, url, method)
    if (captureHealth) {
      if (!inspector) return send(res, 503, { error: 'Trace capture needs the SQLite store.' })
      findBinding(captureHealth[1])
      return send(res, 200, {
        producers: inspector.trace.producerHealth(captureHealth[1]),
        storage: store.health(),
      })
    }

    const runCoverage = route('GET', /^\/api\/runs\/([^/]+)\/coverage$/, url, method)
    if (runCoverage) {
      if (!inspector) return send(res, 503, { error: 'Trace capture needs the SQLite store.' })
      return send(res, 200, inspector.trace.coverage(runCoverage[1]))
    }

    const evidence = route('GET', /^\/api\/runs\/([^/]+)\/evidence$/, url, method)
    if (evidence) {
      if (url.searchParams.get('version') === '2') {
        if (!kit || !inspector) return send(res, 503, { error: 'Evidence export v2 needs the SQLite store.' })
        const bundle = await buildEvidenceV2(
          {
            state: store.get(),
            audit: inspector.audit,
            trace: inspector.trace,
            evidence: kit.repo,
            artifacts: kit.artifacts,
          },
          evidence[1],
        )
        if (!bundle) return send(res, 404, { error: 'Run not found.' })
        // The export is a fixed snapshot; recording that it was made comes after its cutoff.
        await store.update((state) => {
          appendAudit(state, {
            actor,
            actorId: principal.id,
            actorRole: principal.role,
            kind: 'system',
            title: 'Evidence exported',
            detail: `Version 2, digest ${bundle.integrity.digest.slice(0, 16)}, through audit #${bundle.cutoff.auditSeq ?? 'none'} and trace #${bundle.cutoff.traceSeq ?? 'none'}.`,
            bindingId: bundle.run.bindingId,
            runId: bundle.run.id,
            stage: null,
            policyVersion: bundle.run.policyVersion,
            ruleId: 'EVIDENCE-EXPORTED',
            refs: [bundle.integrity.digest],
          })
        })
        return url.searchParams.has('download')
          ? sendText(
              res,
              200,
              'application/json',
              JSON.stringify(bundle, null, 2),
              `${bundle.run.id}-evidence-v2.json`,
            )
          : send(res, 200, bundle)
      }
      const bundle = buildEvidence(store.get(), evidence[1])
      if (!bundle) return send(res, 404, { error: 'Run not found.' })
      const download = url.searchParams.has('download')
      if (url.searchParams.get('format') === 'markdown') {
        return sendText(
          res,
          200,
          'text/markdown',
          evidenceMarkdown(bundle),
          download ? `${bundle.run.id}-evidence.md` : undefined,
        )
      }
      if (download) {
        return sendText(
          res,
          200,
          'application/json',
          JSON.stringify(bundle, null, 2),
          `${bundle.run.id}-evidence.json`,
        )
      }
      return send(res, 200, bundle)
    }

    // --- test evidence: import, upload, read ---------------------------------------------------
    const needEvidence = () =>
      evidence
        ? null
        : send(res, 503, { error: 'Test evidence needs the SQLite store; run `pnpm migrate:sqlite`.' })
    const runOf = (id: string) => runById(id)

    const importRun = route('POST', /^\/api\/runs\/([^/]+)\/ingestions$/, url, method)
    if (importRun) {
      if (!kit || !inspector) return needEvidence()
      const run = runOf(importRun[1])
      if (!run) return send(res, 404, { error: 'Run not found.' })
      const body = parseBody(ingestBody, parseJson(await readRaw(req, LIMITS.reportBytes + 1_000_000)))
      let attemptId = body.attemptId ?? null
      if (producer?.attemptId) {
        if (attemptId && attemptId !== producer.attemptId)
          return send(res, 403, { error: 'This credential is limited to another attempt.' })
        attemptId = producer.attemptId
      }
      const text = typeof body.report === 'string' ? body.report : JSON.stringify(body.report)
      try {
        const outcome = await ingestReport(
          {
            store,
            evidence: kit.repo,
            artifacts: kit.artifacts,
            trace: inspector.trace,
            evidenceRoots: kit.roots,
          },
          {
            run,
            format: body.format,
            body: text,
            attemptId,
            manifest: body.manifest,
            idempotencyKey:
              body.idempotencyKey ??
              (typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null),
            submitter: producer
              ? { kind: 'producer', id: producer.id, name: producer.label, role: null, actor }
              : { kind: 'manual', id: principal.id, name: principal.name, role: principal.role, actor },
          },
        )
        return send(res, outcome.replay ? 200 : 201, outcome)
      } catch (error) {
        if (error instanceof IngestionRejected)
          return send(res, error.status, { error: error.message, receipt: error.receipt })
        throw error
      }
    }

    const uploadArtifact = route('POST', /^\/api\/runs\/([^/]+)\/artifacts$/, url, method)
    if (uploadArtifact) {
      if (!kit) return needEvidence()
      const run = runOf(uploadArtifact[1])
      if (!run) return send(res, 404, { error: 'Run not found.' })
      let attemptId = url.searchParams.get('attemptId')
      if (producer?.attemptId) {
        if (attemptId && attemptId !== producer.attemptId)
          return send(res, 403, { error: 'This credential is limited to another attempt.' })
        attemptId = producer.attemptId
      }
      if (attemptId && !attemptIdsOf(run).has(attemptId))
        return send(res, 400, { error: 'That attempt does not belong to this run.' })
      const name = safeName(
        url.searchParams.get('name') ?? String(req.headers['x-artifact-name'] ?? ''),
        'artifact',
      )
      const declaredHash =
        (url.searchParams.get('sha256') ?? String(req.headers['x-artifact-sha256'] ?? '')) || null
      if (declaredHash && !/^[0-9a-fA-F]{64}$/.test(declaredHash))
        return send(res, 400, { error: 'sha256 must be 64 hex characters.' })
      const room = LIMITS.runArtifactBytes - kit.repo.runBytes(run.id)
      if (room <= 0) return send(res, 413, { error: 'This run has reached its artifact storage limit.' })
      try {
        await kit.artifacts.ensureSpace(Number(req.headers['content-length']) || 0)
        const staged = await kit.artifacts.stage(req, Math.min(LIMITS.artifactBytes, room))
        await kit.artifacts.ensureSpace(staged.size).catch(async (error) => {
          await kit.artifacts.discard(staged)
          throw error
        })
        const stored = await kit.artifacts.commit(staged, {
          mime: String(req.headers['content-type'] ?? '') || null,
          sha256: declaredHash,
        })
        const record = {
          id: `art_${randomUUID().slice(0, 12)}`,
          bindingId: run.bindingId,
          runId: run.id,
          attemptId,
          executionId: null,
          testResultId: null,
          name,
          mime: stored.mime,
          size: stored.size,
          sha256: stored.sha256,
          originalSha256: stored.originalSha256,
          origin: 'upload' as const,
          redaction: stored.redaction,
          availability: 'available' as const,
          createdAt: new Date().toISOString(),
          createdBy: actor,
          retainUntil: retainUntilFor(settings().retention, new Date().toISOString()),
          expiredAt: null,
          storageKey: stored.storageKey,
        }
        await store.commit(
          (state) => {
            appendAudit(state, {
              actor,
              actorId: principal.id,
              actorRole: producer ? undefined : principal.role,
              kind: 'system',
              title: 'Artifact uploaded',
              detail: `${name} (${stored.mime}, ${stored.size} bytes)${stored.redaction.applied ? `, ${stored.redaction.markers} value(s) redacted` : ''}`,
              bindingId: run.bindingId,
              runId: run.id,
              stage: null,
              policyVersion: run.policyVersion,
              ruleId: 'ARTIFACT-UPLOADED',
              refs: [record.id],
              attemptId: attemptId ?? undefined,
            })
          },
          () => kit.repo.insertArtifact(record),
        )
        const { storageKey: _key, ...visible } = record
        return send(res, 201, visible)
      } catch (error) {
        if (error instanceof ArtifactRejected) return send(res, error.status, { error: error.message })
        throw error
      }
    }

    const credentialCreate = route('POST', /^\/api\/runs\/([^/]+)\/ingestion-credentials$/, url, method)
    if (credentialCreate) {
      if (!kit) return needEvidence()
      const run = runOf(credentialCreate[1])
      if (!run) return send(res, 404, { error: 'Run not found.' })
      const body = parseBody(credentialBody, await readBody(req))
      if (body.attemptId && !attemptIdsOf(run).has(body.attemptId))
        return send(res, 400, { error: 'That attempt does not belong to this run.' })
      const created = kit.repo.createCredential({
        label: body.label,
        bindingId: run.bindingId,
        runId: run.id,
        attemptId: body.attemptId ?? null,
        createdBy: actor,
        ttlMinutes: body.ttlMinutes,
      })
      await store.update((state) => {
        appendAudit(state, {
          actor,
          actorId: principal.id,
          actorRole: principal.role,
          reason: body.reason,
          kind: 'system',
          title: 'Evidence credential issued',
          detail: `${body.label}: limited to run ${run.id}${body.attemptId ? ` attempt ${body.attemptId}` : ''}, expires ${created.credential.expiresAt}`,
          bindingId: run.bindingId,
          runId: run.id,
          stage: null,
          policyVersion: run.policyVersion,
          ruleId: 'EVIDENCE-CREDENTIAL',
          refs: [created.credential.id],
        })
      })
      // The token is shown exactly once.
      return send(res, 201, { ...created.credential, token: created.token })
    }

    const credentialList = route('GET', /^\/api\/runs\/([^/]+)\/ingestion-credentials$/, url, method)
    if (credentialList) {
      if (!kit) return needEvidence()
      return send(res, 200, { credentials: kit.repo.credentialsForRun(credentialList[1]) })
    }

    const credentialRevoke = route(
      'DELETE',
      /^\/api\/runs\/([^/]+)\/ingestion-credentials\/([^/]+)$/,
      url,
      method,
    )
    if (credentialRevoke) {
      if (!kit) return needEvidence()
      if (!kit.repo.revokeCredential(credentialRevoke[2], credentialRevoke[1]))
        return send(res, 404, { error: 'No active credential with that id on this run.' })
      return send(res, 200, { revoked: credentialRevoke[2] })
    }

    const testList = route('GET', /^\/api\/runs\/([^/]+)\/tests$/, url, method)
    if (testList) {
      if (!kit) return needEvidence()
      if (!runOf(testList[1])) return send(res, 404, { error: 'Run not found.' })
      const status = url.searchParams.get('status') as never
      const page = kit.repo.resultsForRun(
        testList[1],
        {
          attemptId: url.searchParams.get('attemptId') ?? undefined,
          status: status ?? undefined,
          text: url.searchParams.get('q') ?? undefined,
          failingOnly: url.searchParams.get('failing') === '1',
        },
        pageParam(url, 'limit', 200, 500),
        url.searchParams.has('after') ? pageParam(url, 'after', -1, Number.MAX_SAFE_INTEGER) : -1,
        url.searchParams.get('executionId') ?? undefined,
      )
      return send(res, 200, { executions: kit.repo.executionsForRun(testList[1]), ...page })
    }

    const failureList = route('GET', /^\/api\/runs\/([^/]+)\/failures$/, url, method)
    if (failureList) {
      if (!kit || !inspector) return needEvidence()
      const run = runOf(failureList[1])
      if (!run) return send(res, 404, { error: 'Run not found.' })
      const failures = buildFailures({
        run,
        stored: kit.repo.failuresForRun(run.id),
        results: kit.repo.allResultsForRun(run.id),
        receipts: kit.repo.receiptsForRun(run.id),
        coverage: inspector.trace.coverage(run.id),
      })
      const reach: Record<string, { runs: number; occurrences: number }> = {}
      for (const failure of failures)
        reach[failure.fingerprint] ??= kit.repo.fingerprintReach(run.bindingId, failure.fingerprint)
      return send(res, 200, { failures, reach })
    }

    const artifactList = route('GET', /^\/api\/runs\/([^/]+)\/artifacts$/, url, method)
    if (artifactList) {
      if (!kit) return needEvidence()
      if (!runOf(artifactList[1])) return send(res, 404, { error: 'Run not found.' })
      const records = kit.repo.artifactsForRun(artifactList[1])
      // Integrity is re-checked against the bytes on disk, so a changed or missing file is visible here.
      const checked = await Promise.all(
        records.map(async (record) => ({
          ...record,
          integrity:
            record.availability === 'available'
              ? (await kit.artifacts.verify(record.sha256))
                ? 'intact'
                : 'mismatch'
              : 'not_kept',
        })),
      )
      return send(res, 200, { artifacts: checked })
    }

    const receiptList = route('GET', /^\/api\/runs\/([^/]+)\/ingestions$/, url, method)
    if (receiptList) {
      if (!kit) return needEvidence()
      if (!runOf(receiptList[1])) return send(res, 404, { error: 'Run not found.' })
      return send(res, 200, { receipts: kit.repo.receiptsForRun(receiptList[1]) })
    }

    const artifactContent = route('GET', /^\/api\/artifacts\/([^/]+)\/content$/, url, method)
    if (artifactContent) {
      if (!kit) return needEvidence()
      const record = kit.repo.artifact(artifactContent[1])
      if (!record) return send(res, 404, { error: 'Artifact not found.' })
      if (record.availability !== 'available') {
        return send(res, 410, {
          error: `This artifact is ${record.availability}: its metadata is kept, its content is not.`,
        })
      }
      if (!(await kit.artifacts.verify(record.storageKey))) {
        return send(res, 409, {
          error: 'The stored bytes no longer match their recorded hash, so they are not served.',
        })
      }
      const delivery = deliveryOf(record.mime)
      const attachment = !delivery.inline || url.searchParams.get('download') === '1'
      const key = `${principal.id}:${record.id}`
      const last = artifactAccess.get(key) ?? 0
      if (Date.now() - last > 10 * 60_000) {
        artifactAccess.set(key, Date.now())
        await store.update((state) => {
          appendAudit(state, {
            actor,
            actorId: principal.id,
            actorRole: principal.role,
            kind: 'system',
            title: attachment ? 'Artifact downloaded' : 'Artifact viewed',
            detail: `${record.name} (${record.mime}, ${record.size} bytes)`,
            bindingId: record.bindingId,
            runId: record.runId,
            stage: null,
            policyVersion: null,
            ruleId: 'ARTIFACT-ACCESS',
            refs: [record.id],
          })
        })
      }
      res.writeHead(200, {
        'content-type': delivery.contentType,
        'content-length': String(record.size),
        'content-disposition': `${attachment ? 'attachment' : 'inline'}; filename="${record.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(record.name)}`,
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cross-origin-resource-policy': 'same-origin',
        'cache-control': 'private, no-store',
        'x-artifact-sha256': record.sha256,
      })
      kit.artifacts.open(record.storageKey).pipe(res)
      return
    }

    // --- retention: artifact and trace expiry; audit history is never deleted automatically -------------
    if (route('GET', /^\/api\/retention$/, url, method)) {
      return send(res, 200, {
        policy: settings().retention ?? null,
        auditDeletion: 'never',
        note: 'Artifact bytes expire but their records stay as tombstones. A finished run’s trace is thinned only under an explicit policy, and the gap is shown in its coverage.',
      })
    }

    if (route('PUT', /^\/api\/retention$/, url, method)) {
      if (!kit) return send(res, 503, { error: 'Retention needs the SQLite store.' })
      const body = parseBody(retentionBody, await readBody(req))
      const policy = {
        artifactDays: body.artifactDays,
        traceDays: body.traceDays,
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
        reason: body.reason,
      }
      await store.commit(
        (state) => {
          const before = state.settings.retention ?? null
          state.settings.retention = policy
          appendAudit(state, {
            actor,
            actorId: principal.id,
            actorRole: principal.role,
            reason: body.reason,
            kind: 'system',
            title: 'Retention policy changed',
            detail: `Artifacts: ${before?.artifactDays ?? 'kept'} → ${policy.artifactDays ?? 'kept'} day(s). Trace: ${before?.traceDays ?? 'kept'} → ${policy.traceDays ?? 'kept'} day(s).`,
            bindingId: null,
            runId: null,
            stage: null,
            policyVersion: null,
            ruleId: 'RETENTION-POLICY',
          })
        },
        () => applyArtifactPolicy(durable!.database, policy),
      )
      const swept = await sweepRetention({
        db: durable!.database,
        evidence: kit.repo,
        artifacts: kit.artifacts,
        store,
      })
      return send(res, 200, { policy, swept })
    }

    // --- operator controls: every one is reasoned, idempotent and revision-checked ---------------------
    const controlOptions = (body: {
      requestId?: string
      expectedRevision?: number
      attemptId?: string
    }): ControlOptions => ({
      requestId:
        body.requestId ??
        (typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined),
      actorId: principal.id,
      actorRole: principal.role,
      expectedRevision: body.expectedRevision ?? null,
      attemptId: body.attemptId ?? null,
    })

    const review = route('POST', /^\/api\/runs\/([^/]+)\/review$/, url, method)
    if (review) {
      const body = parseBody(reviewBody, await readBody(req))
      return send(
        res,
        200,
        await orchestrator.review(
          review[1],
          body.stage,
          body.decision,
          body.note,
          actor,
          controlOptions(body),
        ),
      )
    }

    const pauseRun = route('POST', /^\/api\/runs\/([^/]+)\/pause$/, url, method)
    if (pauseRun) {
      const body = parseBody(controlBody, await readBody(req))
      return send(res, 200, await orchestrator.pause(pauseRun[1], body.reason, actor, controlOptions(body)))
    }

    const resumeRun = route('POST', /^\/api\/runs\/([^/]+)\/resume$/, url, method)
    if (resumeRun) {
      const body = parseBody(controlBody, await readBody(req))
      return send(res, 200, await orchestrator.resume(resumeRun[1], body.reason, actor, controlOptions(body)))
    }

    const repairRun = route('POST', /^\/api\/runs\/([^/]+)\/repair$/, url, method)
    if (repairRun) {
      const body = parseBody(controlBody, await readBody(req))
      return send(
        res,
        200,
        await orchestrator.authorizeRepair(repairRun[1], body.reason, actor, controlOptions(body)),
      )
    }

    const cancel = route('POST', /^\/api\/runs\/([^/]+)\/cancel$/, url, method)
    if (cancel) {
      const body = parseBody(stopBody, await readBody(req))
      return send(res, 200, await orchestrator.stop(cancel[1], body.reason, actor, controlOptions(body)))
    }

    const controls = route('GET', /^\/api\/runs\/([^/]+)\/controls$/, url, method)
    if (controls) {
      const run = runById(controls[1])
      if (!run) return send(res, 404, { error: 'Run not found.' })
      return send(res, 200, run.control ?? { revision: 0, pause: 'none', requests: [] })
    }

    return send(res, 404, { error: 'Not found' })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Server error'
    if (error instanceof ControlError)
      return send(res, error.status, { error: error.message, code: error.code })
    if (error instanceof StorageError) return send(res, 503, { error: message, code: 'storage_unavailable' })
    if (error instanceof NotFound) return send(res, 404, { error: message })
    // A programming error is the Tower's fault, not the caller's: say so and keep the stack in the log.
    if (
      error instanceof TypeError ||
      error instanceof RangeError ||
      error instanceof ReferenceError ||
      !(error instanceof Error)
    ) {
      console.error(`[tower] ${method} ${url.pathname} failed:`, error)
      return send(res, 500, { error: message, code: 'internal_error' })
    }
    // Everything else a handler throws is a refusal with a message meant for the caller.
    return send(res, 400, { error: message })
  }
})

await seedBuiltInSkills()
  .then((seeded) => {
    const changed = [...seeded.installed, ...seeded.updated]
    if (changed.length > 0) console.log(`[tower] built-in skills ready: ${changed.join(', ')}`)
    if (seeded.skipped.length > 0)
      console.warn(
        `[tower] built-in skill ids already used by a catalog skill, left alone: ${seeded.skipped.join(', ')}`,
      )
  })
  .catch((error) => console.warn('[tower] could not seed built-in skills', error))

server.listen(PORT, HOST, () => console.log(`Control Tower API listening on http://${HOST}:${PORT}`))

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
    void runtimes.stopAll().finally(() => process.exit(0))
  })
}
