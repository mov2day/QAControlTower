import type { DiscoveryResult, RunScope, RuntimeCoverageAnswer, RepoMemoryEntry } from './types'
import type { AgentRulesCheck } from './lib/rules'
import type {
  AgentConfig,
  StackDetection,
  RuntimesResponse,
  LaunchContext,
  RuntimeId,
  ArtifactView,
  AuditFilter,
  FailureListResponse,
  ImportOutcome,
  IngestionReceipt,
  ProducerCredentialInfo,
  TestListResponse,
  TestStatus,
  ControlOutcome,
  AuditPage,
  AuditVerification,
  AuditVerificationReport,
  RunAttemptsResponse,
  RunDetail,
  RunSnapshotResponse,
  TraceCoverage,
  TraceEvent,
  TraceFilter,
  TracePage,
  DirectoryListing,
  Binding,
  GovernanceTemplate,
  InstructionVersion,
  PolicyFileStatus,
  PublishedConfigAnswer,
  RolloutOutcome,
  StaleBinding,
  ProbeResult,
  OrgPolicy,
  Principal,
  Role,
  TokenInfo,
  WebhookDelivery,
  WebhookInfo,
  ConnectorInfo,
  McpServerInfo,
  McpToolInfo,
  PluginInfo,
  Metrics,
  RunLedger,
  NotifyEvent,
  ProviderModel,
  Repository,
  Run,
  SkillRef,
  Stage,
  TowerState,
  QueuedRun,
  RunTrigger,
  TestHistory,
  TriggerSchedule,
  TriggersResponse,
} from './types'

const BASE = import.meta.env.DEV ? (import.meta.env.VITE_API_URL ?? 'http://127.0.0.1:8787') : ''

/** Where the API answers, for showing someone a URL to call. */
export const apiOrigin = () => BASE || location.origin

const TOKEN_KEY = 'ct.token'

/** Storage can throw in private windows or with blocked site data; sign-in then lasts one page load. */
let memoryToken: string | null = null

export const getToken = (): string | null => {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? memoryToken
  } catch {
    return memoryToken
  }
}

export const setToken = (token: string | null) => {
  memoryToken = token
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    // keep the in-memory copy
  }
}

export class AuthError extends Error {}

/** The browser could not talk to the API at all (not running, blocked, or an origin it refuses). */
export class NetworkError extends Error {}

export const networkMessage = (origin: string, base: string) =>
  `Cannot reach the Control Tower API at ${base || origin}. Check that it is running, and that this page is open at ` +
  `${origin.includes('5173') ? origin : 'http://localhost:5173'} (the API only accepts pages from its allowed origins; ` +
  `add yours with CT_ALLOWED_ORIGINS).`

/** fetch that turns the browser's opaque "Failed to fetch" into something a person can act on. */
async function request(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init)
  } catch (error) {
    if (error instanceof TypeError) throw new NetworkError(networkMessage(location.origin, BASE))
    throw error
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken()
  const response = await request(`${BASE}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  })
  const text = await response.text()
  const data = text ? JSON.parse(text) : null
  if (response.status === 401) throw new AuthError(data?.error ?? 'Authentication required.')
  if (!response.ok) throw new Error(data?.error ?? `Request failed: ${response.status}`)
  return data as T
}

/** The last polled state and its tag: an unchanged poll costs a 304 and returns the same object. */
let lastState: { etag: string; token: string | null; value: TowerState } | null = null

async function pollState(): Promise<TowerState> {
  const token = getToken()
  const known = lastState?.token === token ? lastState : null
  const response = await request(`${BASE}/api/state`, {
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(known ? { 'if-none-match': known.etag } : {}),
    },
  })
  if (response.status === 304 && known) return known.value
  const text = await response.text()
  const data = text ? JSON.parse(text) : null
  if (response.status === 401) throw new AuthError(data?.error ?? 'Authentication required.')
  if (!response.ok) throw new Error(data?.error ?? `Request failed: ${response.status}`)
  const etag = response.headers.get('etag')
  lastState = etag ? { etag, token, value: data as TowerState } : null
  return data as TowerState
}

/** Authenticated download: a plain link cannot carry the bearer token. */
export async function downloadFile(path: string, filename: string) {
  const token = getToken()
  const response = await request(`${BASE}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })
  if (response.status === 401) throw new AuthError('Authentication required.')
  if (!response.ok) throw new Error(`Download failed: ${response.status}`)
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

export interface ControlRequestOptions {
  requestId?: string
  expectedRevision?: number
  attemptId?: string
}

const query = (params: Record<string, string | number | boolean | undefined | null>) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '' || value === false) continue
    search.set(key, value === true ? '1' : String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

export const api = {
  runTests: (
    runId: string,
    params: { failing?: boolean; q?: string; attemptId?: string; status?: TestStatus; limit?: number } = {},
  ) =>
    call<TestListResponse>(
      `/api/runs/${encodeURIComponent(runId)}/tests${query({ failing: params.failing, q: params.q, attemptId: params.attemptId, status: params.status, limit: params.limit ?? 500 })}`,
    ),
  runFailures: (runId: string) =>
    call<FailureListResponse>(`/api/runs/${encodeURIComponent(runId)}/failures`),
  runArtifacts: (runId: string) =>
    call<{ artifacts: ArtifactView[] }>(`/api/runs/${encodeURIComponent(runId)}/artifacts`),
  runImports: (runId: string) =>
    call<{ receipts: IngestionReceipt[] }>(`/api/runs/${encodeURIComponent(runId)}/ingestions`),
  importReport: (
    runId: string,
    body: {
      format: 'generic' | 'junit' | 'playwright'
      attemptId?: string
      report: unknown
      manifest?: { path: string; artifactId?: string; sha256?: string }[]
    },
    idempotencyKey?: string,
  ) =>
    call<ImportOutcome>(`/api/runs/${encodeURIComponent(runId)}/ingestions`, {
      method: 'POST',
      body: JSON.stringify({ ...body, ...(idempotencyKey ? { idempotencyKey } : {}) }),
    }),
  uploadArtifact: async (runId: string, file: File, attemptId?: string) => {
    const token = getToken()
    const response = await request(
      `${BASE}/api/runs/${encodeURIComponent(runId)}/artifacts${query({ name: file.name, attemptId })}`,
      {
        method: 'POST',
        headers: {
          'content-type': file.type || 'application/octet-stream',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: file,
      },
    )
    const data = await response.json().catch(() => null)
    if (!response.ok) throw new Error(data?.error ?? `Upload failed: ${response.status}`)
    return data as ArtifactView
  },
  artifactBlob: async (artifactId: string) => {
    const token = getToken()
    const response = await request(`${BASE}/api/artifacts/${encodeURIComponent(artifactId)}/content`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })
    if (!response.ok)
      throw new Error(
        ((await response.json().catch(() => null)) as { error?: string } | null)?.error ??
          `Could not load the artifact: ${response.status}`,
      )
    return response.blob()
  },
  downloadArtifact: (artifactId: string, name: string) =>
    downloadFile(`/api/artifacts/${encodeURIComponent(artifactId)}/content?download=1`, name),
  credentials: (runId: string) =>
    call<{ credentials: ProducerCredentialInfo[] }>(
      `/api/runs/${encodeURIComponent(runId)}/ingestion-credentials`,
    ),
  issueCredential: (
    runId: string,
    input: { label: string; reason: string; attemptId?: string; ttlMinutes?: number },
  ) =>
    call<ProducerCredentialInfo & { token: string }>(
      `/api/runs/${encodeURIComponent(runId)}/ingestion-credentials`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  revokeCredential: (runId: string, id: string) =>
    call<{ revoked: string }>(
      `/api/runs/${encodeURIComponent(runId)}/ingestion-credentials/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  run: (runId: string) => call<RunDetail>(`/api/runs/${encodeURIComponent(runId)}`),
  runLedger: (runId: string) => call<RunLedger>(`/api/runs/${encodeURIComponent(runId)}/ledger`),
  runSnapshot: (runId: string) =>
    call<RunSnapshotResponse>(`/api/runs/${encodeURIComponent(runId)}/snapshot`),
  runAttempts: (runId: string) =>
    call<RunAttemptsResponse>(`/api/runs/${encodeURIComponent(runId)}/attempts`),
  runCoverage: (runId: string) => call<TraceCoverage>(`/api/runs/${encodeURIComponent(runId)}/coverage`),
  runEvents: (runId: string, filter: TraceFilter = {}, after = 0, limit = 100) =>
    call<TracePage>(
      `/api/runs/${encodeURIComponent(runId)}/events${query({ ...filter, after: after || undefined, limit })}`,
    ),
  runEvent: (runId: string, eventId: string) =>
    call<TraceEvent>(`/api/runs/${encodeURIComponent(runId)}/events/${encodeURIComponent(eventId)}`),
  auditSearch: (filter: AuditFilter = {}, cursor: number | null = null, limit = 50) =>
    call<AuditPage>(`/api/audit${query({ ...filter, cursor: cursor ?? undefined, limit })}`),
  auditVerifyRange: (range: { fromSeq?: number; toSeq?: number } = {}) =>
    call<AuditVerificationReport>(`/api/audit/verify${query(range)}`),
  rulesCheck: (bindingId: string, agentId: string, authority: AgentConfig['authority']) =>
    call<AgentRulesCheck>(`/api/bindings/${bindingId}/rules-check`, {
      method: 'POST',
      body: JSON.stringify({ agentId, authority }),
    }),
  files: (bindingId: string, dir: string) =>
    call<DirectoryListing>(`/api/bindings/${bindingId}/files?dir=${encodeURIComponent(dir)}`),
  patternCounts: (bindingId: string, patterns: string[]) =>
    call<Record<string, { matches: number | null; sample: string[] }>>(
      `/api/bindings/${bindingId}/pattern-counts`,
      {
        method: 'POST',
        body: JSON.stringify({ patterns }),
      },
    ),
  stale: () => call<StaleBinding[]>('/api/rollout'),
  rollout: (bindingIds?: string[]) =>
    call<RolloutOutcome[]>('/api/rollout', { method: 'POST', body: JSON.stringify({ bindingIds }) }),
  webhooks: () => call<{ webhooks: WebhookInfo[]; recent: WebhookDelivery[] }>('/api/webhooks'),
  addWebhook: (hook: { url: string; format: 'json' | 'slack'; events: NotifyEvent[]; secret?: string }) =>
    call<WebhookInfo>('/api/webhooks', { method: 'POST', body: JSON.stringify(hook) }),
  testWebhook: (id: string) =>
    call<{ ok: boolean; error?: string }>(`/api/webhooks/${id}/test`, { method: 'POST', body: '{}' }),
  removeWebhook: (id: string) => call(`/api/webhooks/${id}`, { method: 'DELETE' }),
  metrics: (days = 30, filters: { runtime?: string; launchPath?: string } = {}) => {
    const params = new URLSearchParams({ days: String(days), ...filters })
    return call<Metrics>(`/api/metrics?${params}`)
  },
  probe: (bindingId: string, request: { agentId: string; tool: string; target: string }) =>
    call<ProbeResult>(`/api/bindings/${bindingId}/probe`, { method: 'POST', body: JSON.stringify(request) }),
  templates: () => call<GovernanceTemplate[]>('/api/templates'),
  applyTemplate: (bindingId: string, template: string, params: GovernanceTemplate['defaults']) =>
    call<Binding>(`/api/bindings/${bindingId}/apply-template`, {
      method: 'POST',
      body: JSON.stringify({ template, params }),
    }),
  orgPolicy: () => call<OrgPolicy>('/api/org-policy'),
  saveOrgPolicy: (policy: Omit<OrgPolicy, 'updatedAt' | 'updatedBy'>) =>
    call<OrgPolicy>('/api/org-policy', { method: 'PUT', body: JSON.stringify(policy) }),
  emergencyDeny: (reason: string) =>
    call('/api/emergency/deny', {
      method: 'POST',
      body: JSON.stringify({ reason, confirmation: 'DENY ALL' }),
    }),
  emergencyLift: (reason: string) =>
    call('/api/emergency/lift', { method: 'POST', body: JSON.stringify({ reason }) }),
  requestReinstatement: (bindingId: string, reason: string) =>
    call<Binding>(`/api/bindings/${bindingId}/reinstate/request`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  approveReinstatement: (bindingId: string, reason: string) =>
    call<Binding>(`/api/bindings/${bindingId}/reinstate/approve`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  cancelReinstatement: (bindingId: string) =>
    call(`/api/bindings/${bindingId}/reinstate`, { method: 'DELETE' }),
  unresolvedEvents: (bindingId: string) =>
    call<{ events: TraceEvent[] }>(`/api/bindings/${bindingId}/unresolved-events?limit=200`),
  launch: (bindingId: string) => call<{ launch: LaunchContext | null }>(`/api/bindings/${bindingId}/launch`),
  policyStatus: (bindingId: string) => call<PolicyFileStatus>(`/api/bindings/${bindingId}/policy-status`),
  instructionHistory: (bindingId: string, agentId: string) =>
    call<InstructionVersion[]>(`/api/bindings/${bindingId}/instructions/${encodeURIComponent(agentId)}`),
  approveInstruction: (bindingId: string, agentId: string) =>
    call<Binding>(`/api/bindings/${bindingId}/instructions/${encodeURIComponent(agentId)}/approve`, {
      method: 'POST',
      body: '{}',
    }),
  repoMemory: (bindingId: string) =>
    call<{ entries: RepoMemoryEntry[]; counts: Record<'proposed' | 'approved' | 'rejected', number> }>(
      `/api/bindings/${bindingId}/memory`,
    ),
  memorySummary: () =>
    call<Record<string, Record<'proposed' | 'approved' | 'rejected', number>>>('/api/memory/summary'),
  seedMemory: (bindingId: string) =>
    call<{ found: number; proposed: number }>(`/api/bindings/${bindingId}/memory/seed`, {
      method: 'POST',
      body: '{}',
    }),
  syncMemory: (bindingId: string) =>
    call<{ file: string; entries: number; changed: boolean }>(`/api/bindings/${bindingId}/memory/sync`, {
      method: 'POST',
      body: '{}',
    }),
  decideMemory: (bindingId: string, id: string, decision: 'approve' | 'reject') =>
    call<RepoMemoryEntry>(`/api/bindings/${bindingId}/memory/${id}/${decision}`, {
      method: 'POST',
      body: '{}',
    }),
  deleteMemory: (bindingId: string, id: string) =>
    call(`/api/bindings/${bindingId}/memory/${id}`, { method: 'DELETE' }),
  downloadEvidence: (runId: string, format: 'json' | 'markdown' | 'v2') =>
    downloadFile(
      `/api/runs/${runId}/evidence?download=1${format === 'markdown' ? '&format=markdown' : format === 'v2' ? '&version=2' : ''}`,
      format === 'v2'
        ? `${runId}-evidence-v2.json`
        : `${runId}-evidence.${format === 'markdown' ? 'md' : 'json'}`,
    ),
  me: () => call<Principal>('/api/me'),
  auditVerify: () => call<AuditVerification>('/api/audit/verify'),
  tokens: () => call<TokenInfo[]>('/api/tokens'),
  triggers: (bindingId: string) =>
    call<TriggersResponse>(`/api/triggers?bindingId=${encodeURIComponent(bindingId)}`),
  createTrigger: (body: {
    bindingId: string
    name: string
    kind: RunTrigger['kind']
    task: string
    schedule?: TriggerSchedule
  }) =>
    call<{ trigger: RunTrigger; token?: string }>('/api/triggers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateTrigger: (id: string, changes: { enabled?: boolean }) =>
    call<RunTrigger>(`/api/triggers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(changes),
    }),
  removeTrigger: (id: string) =>
    call<{ removed: string }>(`/api/triggers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  fireTrigger: (id: string, params: Record<string, string> = {}) =>
    call<{ runId?: string; queuedId?: string; status: string }>(
      `/api/triggers/${encodeURIComponent(id)}/fire`,
      {
        method: 'POST',
        body: JSON.stringify({ params }),
      },
    ),
  replaceTriggerToken: (id: string) =>
    call<{ token: string }>(`/api/triggers/${encodeURIComponent(id)}/token`, { method: 'POST', body: '{}' }),
  removeQueued: (id: string) =>
    call<{ removed: string }>(`/api/queue/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testHistory: (bindingId: string) =>
    call<TestHistory>(`/api/bindings/${encodeURIComponent(bindingId)}/test-history`),
  createToken: (name: string, role: Role, expiresInDays?: number) =>
    call<TokenInfo & { token: string }>('/api/tokens', {
      method: 'POST',
      body: JSON.stringify({ name, role, ...(expiresInDays ? { expiresInDays } : {}) }),
    }),
  revokeToken: (id: string) => call<{ revoked: string }>(`/api/tokens/${id}`, { method: 'DELETE' }),
  state: pollState,
  repositories: () => call<Repository[]>('/api/repositories'),
  skills: (repositoryPath: string) =>
    call<SkillRef[]>(`/api/skills?repositoryPath=${encodeURIComponent(repositoryPath)}`),
  stacks: (repositoryPath: string) =>
    call<StackDetection[]>(`/api/stacks?repositoryPath=${encodeURIComponent(repositoryPath)}`),
  connectorTools: (repositoryPath: string, server: string) =>
    call<McpToolInfo[]>('/api/mcp/connector-tools', {
      method: 'POST',
      body: JSON.stringify({ repositoryPath, server }),
    }),
  importSkill: (id: string, repositoryPath: string | null, as?: string) =>
    call<{ id: string; hash: string }>('/api/skills/import', {
      method: 'POST',
      body: JSON.stringify({ id, repositoryPath, ...(as ? { as } : {}) }),
    }),
  runtimes: () => call<RuntimesResponse>('/api/runtimes'),
  models: (repositoryPath: string, runtime: RuntimeId = 'opencode') =>
    call<ProviderModel[]>(
      `/api/models?repositoryPath=${encodeURIComponent(repositoryPath)}&runtime=${encodeURIComponent(runtime)}`,
    ),
  connectors: (repositoryPath: string, runtime: string) =>
    call<DiscoveryResult<ConnectorInfo>>(
      `/api/connectors?repositoryPath=${encodeURIComponent(repositoryPath)}&runtime=${encodeURIComponent(runtime)}`,
    ),
  plugins: (repositoryPath: string, runtime: string) =>
    call<DiscoveryResult<PluginInfo>>(
      `/api/plugins?repositoryPath=${encodeURIComponent(repositoryPath)}&runtime=${encodeURIComponent(runtime)}`,
    ),
  mcp: (repositoryPath: string, refresh = false) =>
    call<McpServerInfo[]>(
      `/api/mcp?repositoryPath=${encodeURIComponent(repositoryPath)}${refresh ? '&refresh=1' : ''}`,
    ),

  createBinding: (repository: Repository, runtime: RuntimeId = 'opencode') =>
    call<Binding>('/api/bindings', {
      method: 'POST',
      body: JSON.stringify({
        repositoryPath: repository.path,
        repositoryName: repository.name,
        runtime,
      }),
    }),
  saveBinding: (id: string, patch: Partial<Binding>) =>
    call<Binding>(`/api/bindings/${id}`, { method: 'PUT', body: JSON.stringify(patch) }),
  runtimeCoverage: (id: string) => call<RuntimeCoverageAnswer>(`/api/bindings/${id}/runtime-coverage`),
  /** Copies this binding's workflow to other runtimes' bindings; `sync` also overwrites siblings that exist. */
  replicate: (id: string, options: { runtimes?: RuntimeId[]; sync?: boolean } = {}) =>
    call<{
      results: { runtime: RuntimeId; bindingId: string; outcome: 'created' | 'synced' | 'unchanged' }[]
      runtimes: RuntimeCoverageAnswer['runtimes']
    }>(`/api/bindings/${id}/replicate`, { method: 'POST', body: JSON.stringify(options) }),
  publish: (id: string) => call<Binding>(`/api/bindings/${id}/publish`, { method: 'POST' }),
  publishedConfig: (id: string) => call<PublishedConfigAnswer>(`/api/bindings/${id}/published-config`),
  discardDraft: (id: string) => call<Binding>(`/api/bindings/${id}/discard-draft`, { method: 'POST' }),
  revoke: (id: string, reason: string) =>
    call<Binding>(`/api/bindings/${id}/revoke`, {
      method: 'POST',
      body: JSON.stringify({ reason, confirmation: 'REVOKE' }),
    }),
  revokeSkill: (id: string, skillId: string, reason: string) =>
    call<Binding>(`/api/bindings/${id}/skills/${encodeURIComponent(skillId)}/revoke`, {
      method: 'POST',
      body: JSON.stringify({ reason, confirmation: 'REVOKE' }),
    }),
  restoreSkill: (id: string, skillId: string, reason: string) =>
    call<Binding>(`/api/bindings/${id}/skills/${encodeURIComponent(skillId)}/restore`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  /** With `queue`, a busy repository answers `{ queued }` instead of refusing. */
  startRun: (bindingId: string, task: string, queue = false) =>
    call<Run | { queued: QueuedRun }>('/api/runs', {
      method: 'POST',
      body: JSON.stringify({ bindingId, task, ...(queue ? { queue: true } : {}) }),
    }),
  /** The stages a task would run, from the same selector and published configuration a launch uses. */
  scopePreview: (bindingId: string, task: string) =>
    call<{ policyVersion: number; scope: RunScope }>(
      `/api/bindings/${bindingId}/scope-preview?task=${encodeURIComponent(task)}`,
    ),
  review: (
    runId: string,
    stage: Stage,
    decision: 'approved' | 'rejected',
    note: string,
    options: ControlRequestOptions = {},
  ) =>
    call<ControlOutcome>(`/api/runs/${runId}/review`, {
      method: 'POST',
      body: JSON.stringify({ stage, decision, note, ...options }),
    }),
  pauseRun: (runId: string, reason: string, options: ControlRequestOptions = {}) =>
    call<ControlOutcome>(`/api/runs/${runId}/pause`, {
      method: 'POST',
      body: JSON.stringify({ reason, ...options }),
    }),
  resumeRun: (runId: string, reason: string, options: ControlRequestOptions = {}) =>
    call<ControlOutcome>(`/api/runs/${runId}/resume`, {
      method: 'POST',
      body: JSON.stringify({ reason, ...options }),
    }),
  authorizeRepair: (runId: string, reason: string, options: ControlRequestOptions = {}) =>
    call<ControlOutcome>(`/api/runs/${runId}/repair`, {
      method: 'POST',
      body: JSON.stringify({ reason, ...options }),
    }),
  cancelRun: (runId: string, reason?: string, options: ControlRequestOptions = {}) =>
    call<ControlOutcome>(`/api/runs/${runId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ ...(reason ? { reason } : {}), ...options }),
    }),
}
