/**
 * Control Tower domain model.
 *
 * Every permission concept here maps onto a real OpenCode v1 config key so that a
 * published binding can actually be compiled and enforced, not merely displayed.
 */

export type Stage = 'research' | 'plan' | 'implement' | 'execute' | 'verify'

export const STAGES: Stage[] = ['research', 'plan', 'implement', 'execute', 'verify']

/** Agent runtimes the Tower can govern. Each one is an adapter in `server/runtime/`. */
export const RUNTIME_IDS = ['opencode', 'claude-code', 'codex'] as const
export type RuntimeId = (typeof RUNTIME_IDS)[number]
export const DEFAULT_RUNTIME: RuntimeId = 'opencode'

/**
 * What the Tower may claim about a runtime, kept apart by mechanism. See
 * docs/superpowers/plans/2026-10-30-runtime-adapters-final-plan.md section 2.
 */
export const GUARANTEE_IDS = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'G11'] as const
export type GuaranteeId = (typeof GUARANTEE_IDS)[number]

/** Weakest first. Only `verified` may be called enforced. */
export const LEVELS = ['not-available', 'proposed', 'configured', 'verified'] as const
export type Level = (typeof LEVELS)[number]

/** Tower-driven runs, or a person using the runtime's own CLI, app or IDE in a governed repository. */
export type LaunchPath = 'tower' | 'manual'

/** Runtimes the capability table describes, including ones without an adapter yet. */
export type DescribedRuntime = RuntimeId | 'codex'

/** OpenCode permission keys the Tower compiles explicitly. */
export const PERMISSION_KEYS = [
  'read',
  'edit',
  'glob',
  'grep',
  'list',
  'bash',
  'task',
  'external_directory',
  'todowrite',
  'question',
  'webfetch',
  'websearch',
  'lsp',
  'doom_loop',
  'skill',
  'plan_enter',
  'plan_exit',
] as const

export type PermissionKey = (typeof PERMISSION_KEYS)[number]

/** The Tower never emits "ask": an unanswered ask blocks a headless run forever. */
export type Decision = 'allow' | 'deny'

/** A resolved rule as reported by `opencode debug agent <id>`. */
export interface ResolvedRule {
  permission: string
  pattern: string
  action: 'allow' | 'deny' | 'ask'
}

/**
 * Default-deny pattern policy. Compiled to an ordered OpenCode pattern map with the
 * default emitted first, because OpenCode resolves rules last-match-wins.
 */
export interface PatternPolicy {
  default: Decision
  allow: string[]
  deny: string[]
}

export interface Delegation {
  enabled: boolean
  allowedAgents: string[]
  maxDepth: number
}

export interface Authority {
  read: PatternPolicy
  edit: PatternPolicy
  bash: PatternPolicy
  webfetch: PatternPolicy
  delegation: Delegation
  externalDirectories: string[]
}

export type AgentRole = 'stage' | 'reviewer' | 'web-reader' | 'mcp-reader' | 'orchestrator' | 'setup'

export interface AgentConfig {
  id: string
  name: string
  description: string
  stage: Stage | null
  /** System agents are compiled when the pipeline needs them; readers are quarantined. */
  role?: AgentRole
  mode: 'primary' | 'subagent' | 'all'
  /** `provider/model`, or null to inherit the binding default. */
  model: string | null
  prompt: string
  builtIn: boolean
  /** Skill ids selected in the Tower. Everything else is denied. */
  skills: string[]
  /** MCP tool ids (`server_tool`) this agent may call; only MCP readers get any. */
  mcpTools?: string[]
  /**
   * Skills of allowed plugins, namespaced `plugin:skill`. Set only when a binding is compiled (never stored), so
   * they are allowed to be called but never preloaded into the agent.
   */
  pluginSkills?: string[]
  authority: Authority
}

export interface McpToolInfo {
  name: string
  description: string
  /** The server's own readOnlyHint; null when it does not say, which is treated as a write. */
  readOnly: boolean | null
}

/** Where a runtime found an MCP server. `tower` is the Tower's own Codex home; the rest are the person's. */
export type McpSource = 'user' | 'project' | 'local' | 'plugin' | 'managed' | 'tower' | 'runtime' | 'account'

export interface McpServerInfo {
  name: string
  readerId: string
  type: 'local' | 'remote'
  enabled: boolean
  tools: McpToolInfo[]
  error: string | null
  /** Where the server was found; absent from older results. */
  source?: McpSource
  /** When the runtime was last asked, as an ISO time. */
  refreshedAt?: string
  /** False when the server is listed for information only and cannot reach a Tower run (see `note`). */
  grantable?: boolean
  note?: string
}

/** What a plugin bundles, as found on disk. Names only; nothing in it is run to read it. */
export interface PluginContents {
  skills: string[]
  agents: string[]
  commands: string[]
  /** Hook events the plugin registers. */
  hooks: string[]
  /** MCP servers it provides, named as the MCP panel lists them. */
  mcpServers: string[]
  /** Connectors or apps it declares. */
  apps: string[]
}

/**
 * A connector or app the person's account has with a runtime (Jira and Confluence through Atlassian, GitHub, Gmail,
 * Canva…). They are account-level, so the runtime lists them wherever it runs.
 */
export interface ConnectorInfo {
  id: string
  name: string
  description: string | null
  runtime: 'claude-code' | 'codex'
  /** Where the runtime found it: the account, a plugin, or the person's own configuration. */
  source: 'account' | 'plugin' | 'user' | 'project'
  /** The runtime's own state for it: connected, needs sign-in, failed, or on/off for apps. */
  status: string
  /** Whether a Tower run can use it, and if not, why. */
  reachesRuns: boolean
  note: string
}

/**
 * A plugin the person allowed for a repository. It is loaded whole into Tower-driven runs (skills, commands,
 * agents, hooks and, through the MCP list, its servers). Names are those Claude Code gives them: `plugin:name`.
 * They are recorded when the plugin is allowed so the published policy, and its hash, name exactly what was agreed.
 */
export interface PluginAccess {
  id: string
  skills: string[]
  agents: string[]
  /** MCP tools this plugin's allowing added, so turning it off removes only those and not tools granted directly. */
  grantedTools?: { server: string; tools: string[] }[]
  /** The version and file identity that were approved; a plugin that no longer matches is not loaded. */
  version?: string | null
  contentHash?: string
  /** The stages this plugin may be used in. Absent: every working agent, as before. */
  stages?: Stage[]
}

/** A plugin a runtime has installed for the person, wherever it was installed from. */
export interface PluginInfo {
  /** `name@marketplace`, as the runtime keys it. */
  id: string
  name: string
  marketplace: string
  runtime: 'claude-code' | 'codex'
  version: string | null
  description: string | null
  /** Where the runtime's own enabled state was read: the person's settings, the repository, or the organisation. */
  source: 'user' | 'project' | 'local' | 'managed'
  /** Whether the runtime itself has it switched on. */
  enabled: boolean
  installed: boolean
  /** The name the runtime's own app shows, when it has one. */
  displayName?: string | null
  /** Delivered from the runtime's account catalog rather than a folder on this machine. */
  remote?: boolean
  /** Where the runtime installed it, when it is installed. */
  path?: string | null
  /** Identity of the installed files, so an update after approval can be told from what was approved. */
  contentHash?: string | null
  contents: PluginContents
}

export interface McpGrantedTool {
  name: string
  /** Write tools are opt-in and force human review of any stage that used one. */
  write: boolean
}

export interface McpAccess {
  server: string
  tools: McpGrantedTool[]
  /** Stages whose agent may delegate to this server's reader. */
  stages: Stage[]
}

export type SkillSource =
  | 'repo-opencode'
  | 'repo-claude'
  | 'repo-agents'
  | 'global-opencode'
  | 'global-claude'
  | 'global-agents'
  | 'tower-catalog'

export interface SkillRef {
  id: string
  description: string
  source: SkillSource
  location: string
  hash: string
  /** True when the skill lives outside the target repo and must be copied in to be usable. */
  external: boolean
  /** Shipped with the Tower and read-only; fork it to customise. */
  builtIn?: boolean
}

export interface Repository {
  name: string
  path: string
  hasOpenCodeDir: boolean
  bindingId: string | null
}

export type ReviewMode = 'blocking' | 'off'

export interface StageGate {
  stage: Stage
  agentId: string
  enabled: boolean
  review: ReviewMode
  /** Independent model review after the stage; missing on bindings created before it existed. */
  autoReview?: boolean
}

export interface Budgets {
  maxRunMinutes: number
  maxRepairAttempts: number
  /** Rework rounds an automated reviewer may request before a human decides. */
  maxReviewRounds?: number
  /** Overrides `maxReviewRounds` for one stage, e.g. 1 for Research and 2 for Implement. */
  reviewRoundsByStage?: Partial<Record<Stage, number>>
  /**
   * What happens when a stage is still failing review at its round limit. `accept` closes it with the
   * open findings recorded as caveats; `ask` stops for a person. Unset keeps the earlier behaviour:
   * ask where the stage has a human gate, accept elsewhere.
   */
  onRoundsExhausted?: 'accept' | 'ask'
  /** Stops the run for a person once the runtime-reported tokens for the whole run pass this. */
  maxRunTokens?: number
  /** Upper bound on the characters of context sent to one stage; the default suits most repositories. */
  maxContextChars?: number
  /**
   * Stages whose first review is skipped when every automated check passed and nothing was denied or
   * flagged. Opt-in and limited to read-mostly stages; the skip is recorded on the stage and in the audit log.
   */
  skipReviewWhenClean?: Array<'research' | 'plan'>
  /**
   * What a failing test command means. `repair` (the default) sends the run back to Implement, or stops
   * for a person when it cannot. `report` is for investigating failures: the run carries on to Verify,
   * which classifies them, and every enabled stage runs whatever the request's wording.
   */
  onTestFailure?: 'repair' | 'report'
}

export type BindingStatus = 'draft' | 'published' | 'revoked'

/** Deterministic triggers that force human review regardless of the stage gate. */
export interface ReviewPolicy {
  assertionChanges: boolean
  sensitivePaths: string[]
}

export interface SkillRevocation {
  id: string
  reason: string
  at: string
}

export type InstructionStatus = 'draft' | 'approved'

/** One immutable revision of an agent's system instruction. */
export interface InstructionVersion {
  agentId: string
  version: number
  /** SHA-256 of `prompt`. Stripped from the prompt text in state responses; fetch the history for it. */
  hash: string
  prompt?: string
  status: InstructionStatus
  createdAt: string
  createdBy: string
  /** Principal id of the author, so approval can require a second person. */
  createdById?: string
  approvedBy?: string
  approvedAt?: string
  /** Policy versions this revision was deployed under. */
  publishedIn: number[]
}

/** What a governed repository does when the Tower stops renewing its signed policy. */
export interface OfflineConfig {
  mode: 'fail-closed' | 'grace'
  /** How long a signed policy stays valid without renewal. */
  ttlMinutes: number
  /** Extra time after expiry that the same (never broader) policy keeps applying; grace mode only. */
  graceMinutes: number
}

export const DEFAULT_OFFLINE: OfflineConfig = { mode: 'fail-closed', ttlMinutes: 24 * 60, graceMinutes: 0 }

/**
 * Organisation hard policy. Every repository's authority is narrowed by it at publish time:
 * a repository can never configure its way past an org-level denial.
 */
export interface OrgPolicy {
  /** Appended to every agent's read, edit and shell deny lists. */
  denyRead: string[]
  denyEdit: string[]
  denyCommands: string[]
  /** When non-empty, agents may fetch only these hosts (`*.example.com` allowed). Empty = unrestricted. */
  allowedHosts: string[]
  updatedAt?: string
  updatedBy?: string
}

/** Rules every agent of one repository obeys, between the organisation policy and an agent's own rules. */
export interface Baseline {
  denyRead: string[]
  denyEdit: string[]
  denyCommands: string[]
}

export interface Governance {
  /** When set, publishing is refused while any agent's current instruction is an unapproved draft. */
  requireInstructionApproval: boolean
  /** `human`: a failed Execute stops for an owner or admin to authorize each repair attempt. */
  repairAuthorization?: 'automatic' | 'human'
}

/** A pending request to bring a revoked binding back, awaiting a second person's approval. */
export interface ReinstatementRequest {
  requestedBy: string
  requestedById: string
  reason: string
  at: string
}

export interface RevocationRecord {
  reason: string
  at: string
  reinstatedAt: string
  requestedBy: string
  approvedBy: string
  reinstatementReason: string
}

export interface Binding {
  id: string
  repositoryName: string
  repositoryPath: string
  /** Repository folders an approved test command may write to (reports, traces, screenshots). Absent: the whole checkout, as before. */
  commandOutputFolders?: string[]
  /** Absent on bindings from before runtimes existed; that means opencode. */
  runtime?: RuntimeId
  /** Guarantees this repository may not run without; publishing fails while one is below verified. */
  requiredGuarantees?: GuaranteeId[]
  status: BindingStatus
  policyVersion: number
  defaultModel: string | null
  agents: AgentConfig[]
  pipeline: StageGate[]
  budgets: Budgets
  reviewPolicy: ReviewPolicy
  /** Denied to every agent, even if selected, until restored and republished. */
  revokedSkills: SkillRevocation[]
  mcpAccess?: McpAccess[]
  /** Plugins loaded whole into Tower-driven Claude Code runs; see `PluginAccess`. */
  pluginAccess?: PluginAccess[]
  governance?: Governance
  baseline?: Baseline
  /** Server-computed hash of the configuration as it stands now; compare with the deployment's. */
  currentConfigHash?: string
  reinstatement?: ReinstatementRequest | null
  /** Past revocations that were reversed, oldest first. */
  revocationHistory?: RevocationRecord[]
  offline?: OfflineConfig
  instructionVersions?: InstructionVersion[]
  createdAt: string
  updatedAt: string
  publishedAt: string | null
  revocation: { reason: string; at: string } | null
  lastDeployment: DeploymentResult | null
}

export interface DeployedAgentReport {
  agentId: string
  tools: Record<string, boolean>
  rules: ResolvedRule[]
  /** Rules that resolved to "ask" — these would stall a headless run. */
  askRules: ResolvedRule[]
  problems: string[]
}

export interface VerificationReport {
  ok: boolean
  checkedAt: string
  agents: DeployedAgentReport[]
  problems: string[]
  /**
   * `readback`: what the runtime itself resolved after deployment (absent means this, for OpenCode).
   * `static`: the Tower checked what it wrote; the runtime did not confirm it.
   */
  mode?: 'readback' | 'static'
  /** Things worth knowing that do not block publishing. */
  warnings?: string[]
  /** The invocation this readback describes; absent on deployments before launch contexts existed. */
  launch?: LaunchContext
  /** Per configuration key, what the runtime resolved and from which layer (Codex readback). */
  keys?: ResolvedKey[]
}

export interface ResolvedKey {
  key: string
  /** As the runtime resolved it, rendered as text; null when no layer set it. */
  value: string | null
  /** `project`, `user`, `sessionFlags`, `mdm`…; null when none. */
  origin: string | null
  status: 'from-project' | 'overridden' | 'missing' | 'not-loaded'
}

export interface DeploymentResult {
  repositoryPath: string
  policyVersion: number
  files: string[]
  /** Tower-installed skill folders removed because the skill was revoked. */
  unmounted: string[]
  /** Missing on deployments made before compiler versioning existed. */
  compilerVersion?: number
  deployedAt: string
  verification: VerificationReport
  /** Skills mounted by this deployment, with the content hash that was deployed. */
  skills?: { id: string; hash: string }[]
  /** SHA-256 of each agent's system instruction as deployed. */
  instructions?: { agentId: string; hash: string }[]
  /** Hash of the organisation policy this deployment was narrowed by (empty when there was none). */
  orgPolicyHash?: string
  /** Hash of the binding's configuration when it was published, to spot unpublished changes. */
  configHash?: string
  /**
   * The configuration that was published. Kept server-side and served by /published-config, never in the
   * polled state; absent on deployments made before it was recorded.
   */
  config?: PublishedConfig
}

/** The part of a binding that publishing enforces; the same fields its config hash covers. */
export interface PublishedConfig {
  agents: AgentConfig[]
  pipeline: StageGate[]
  budgets: Budgets
  reviewPolicy: ReviewPolicy
  mcpAccess: McpAccess[]
  pluginAccess?: PluginAccess[]
  baseline: Baseline | null
  defaultModel: string | null
  /** Ids only: who revoked a skill and why is not configuration. */
  revokedSkills: string[]
  offline: OfflineConfig | null
  requiredGuarantees?: GuaranteeId[]
  commandOutputFolders?: string[]
}

export type PublishedConfigAnswer =
  { available: true; policyVersion: number; config: PublishedConfig } | { available: false }

export const NOTIFY_EVENTS = [
  'review.needed',
  'run.finished',
  'emergency',
  'revocation',
  'security.alert',
  'budget',
] as const
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number]

export interface Webhook {
  id: string
  url: string
  /** `slack` posts {text} for an incoming webhook; `json` posts a structured event. */
  format: 'json' | 'slack'
  /** Empty means every event. */
  events: NotifyEvent[]
  /** When set, `json` deliveries carry an HMAC of the body so the receiver can verify the sender. */
  secret?: string
  createdAt: string
  createdBy: string
}

export type RunStatus =
  | 'pending'
  | 'running'
  | 'awaiting_review'
  /** A pause was requested while work is in flight; it takes effect at the next safe boundary. */
  | 'pause_requested'
  | 'paused'
  /** Stop was requested and recorded; the runtime has not yet confirmed. */
  | 'cancelling'
  /** The Tower restarted mid-run; what happened to the in-flight work is unknown and needs an operator. */
  | 'recovery_required'
  | 'passed'
  | 'failed'
  | 'denied'
  | 'cancelled'

/** Statuses in which a run can still change, so stopping it and showing it as live both apply. */
export const ACTIVE_RUN_STATUSES: RunStatus[] = [
  'pending',
  'running',
  'awaiting_review',
  'pause_requested',
  'paused',
  'cancelling',
  'recovery_required',
]
export const isActiveRun = (run: { status: RunStatus }) => ACTIVE_RUN_STATUSES.includes(run.status)

export type StageStatus =
  | 'pending'
  | 'running'
  | 'awaiting_review'
  | 'approved'
  | 'rejected'
  | 'passed'
  | 'failed'
  | 'skipped'
  | 'cancelled'

export interface DenialRecord {
  at: string
  tool: string
  ruleId: string
  target: string
  detail: string
}

export interface ReviewRecord {
  decision: 'approved' | 'rejected'
  note: string
  at: string
}

/** A shell command the agent ran, as recorded in the OpenCode transcript. */
export interface CommandRecord {
  command: string
  /** Null when OpenCode did not report an exit code; treated as a failure. */
  exit: number | null
  output: string
  /** Evidence source for the exit code; absent on older records. */
  exitSource?: 'runtime' | 'tower-executor' | 'unknown'
  /** How the command was confined; absent when it was not reported. */
  enforcement?: 'runtime-sandbox' | 'tower-executor' | 'unknown'
}

export interface RepairRecord {
  attempt: number
  at: string
  failedCommands: CommandRecord[]
  implementDiff: string
  implementReview: ReviewRecord | null
}

/** Token and cost accounting as the runtime reported it. */
export interface Usage {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  /** Cost in the runtime's own currency units; 0 when it reported none. */
  cost: number
  /** Assistant messages that carried a usage report. False totals mean the runtime reported nothing. */
  reportedMessages: number
}

/** How much context a stage was sent. Characters are exact; tokens are an estimate (characters ÷ 4). */
export interface ContextStats {
  chars: number
  estimatedTokens: number
  sections: { name: string; chars: number; clipped: boolean }[]
}

export type EscalationReason =
  | 'repair_budget_exhausted'
  | 'no_test_evidence'
  | 'assertion_changed'
  | 'sensitive_path_changed'
  | 'review_failed'
  | 'review_rounds_exhausted'
  | 'injection_suspected'
  | 'mcp_write_used'
  /** The run used more tokens than the binding allows. */
  | 'token_budget_exhausted'
  /** The binding requires a person to authorize each repair attempt. */
  | 'repair_authorization'

export interface ReviewFinding {
  severity: 'blocker' | 'major' | 'minor'
  claim: string
  evidence: string
  problem: string
}

export interface CheckResult {
  id: string
  passed: boolean
  /** A failed blocking check forces rework even if the reviewer model passed the stage. */
  blocking: boolean
  detail: string
}

export interface AutoReview {
  round: number
  at: string
  model: string | null
  /** Models reported by the runtime for this review, including a format reminder if needed. */
  observedModels?: string[]
  verdict: 'pass' | 'revise' | 'fail'
  findings: ReviewFinding[]
  feedback: string
  checks: CheckResult[]
  sessionId: string | null
  /** New major findings in a re-review that were not about the previous findings, treated as minor. */
  downgraded?: number
  /** The blocking findings repeated the previous round's, so further rework was judged pointless. */
  noProgress?: boolean
  /** Tokens this review itself used, when the runtime reported them. */
  usage?: Usage
  /** No model reviewed this round: the binding opted this stage out and every automated check passed. */
  skipped?: true
}

export interface ReviewFlag {
  kind: 'assertion_changed' | 'sensitive_path_changed' | 'injection_suspected' | 'mcp_write_used'
  file: string
  detail: string
}

export interface Escalation {
  reason: EscalationReason
  stage: Stage
  detail: string
  at: string
}

export interface StageRun {
  stage: Stage
  agentId: string
  /** Model requested for this attempt, independent of what the runtime reported. */
  requestedModel?: string | null
  /** Model reported by the runtime for the assistant's stage response. */
  observedModel?: string | null
  status: StageStatus
  sessionId: string | null
  /** Identifies this execution of the stage; becomes the id of the archived attempt if it is superseded. */
  attemptId?: string | null
  startedAt: string | null
  endedAt: string | null
  output: string
  diff: string
  /**
   * Present where output and diff were left out, as in the polled state: their sizes in characters.
   * The full stage is in `GET /api/runs/:id`.
   */
  omitted?: { output: number; diff: number }
  denials: DenialRecord[]
  commands: CommandRecord[]
  flags: ReviewFlag[]
  changedFiles?: string[]
  /** URLs returned by quarantined web readers during this stage. */
  fetchedUrls?: string[]
  autoReviews?: AutoReview[]
  /** Tokens the stage's own session used, when the runtime reported them. */
  usage?: Usage
  /** What was sent to the stage. */
  context?: ContextStats
  review: ReviewRecord | null
  error: string | null
}

/** What a run was governed by, captured when it started. Never recomputed from current settings. */
/** Whether an installed runtime version is one the Tower was tested with. */
export interface RuntimeVersionCheck {
  status: 'tested' | 'untested' | 'below-minimum' | 'unknown'
  action: 'none' | 'warn' | 'refuse'
  message: string | null
}

export interface GuaranteeView {
  id: GuaranteeId
  title: string
  level: Level
  note: string | null
  evidence: string | null
  /** Why the level is lower than the evidence's, e.g. verified on another version. */
  capped: string | null
}

/** One lamp of a runtime's readiness strip; `command` is what to run when it is not ready. */
export interface ReadinessCheck {
  id: string
  label: string
  state: 'ok' | 'attention' | 'blocked' | 'unknown'
  detail: string
  command?: string
  /** The launch path the check matters for; absent for both. */
  path?: LaunchPath
}

export interface RuntimeView {
  id: DescribedRuntime
  /** False for a runtime the capability table describes but no adapter runs yet. */
  adapter: boolean
  launch: LaunchContext | null
  version: RuntimeVersionCheck | null
  guarantees: Record<LaunchPath, GuaranteeView[]>
  /** What can happen on this runtime, as sentences. */
  limits: string[]
  readiness: ReadinessCheck[]
}

/** `GET /api/runtimes`: what each runtime can back on this machine. */
export interface RuntimesResponse {
  platform: string
  /** Sandboxed executors that passed their self-test here; empty means Execute cannot run. */
  executors: string[]
  runtimes: RuntimeView[]
}

/**
 * Where and how a runtime was (or would be) started: what a readback or a run actually describes. A
 * publish-time readback is a snapshot of one invocation; a later session may differ in any of these.
 */
export interface LaunchContext {
  runtime: DescribedRuntime
  version: string | null
  /** Absolute path of the runtime binary found on PATH; null when not found. */
  binary: string | null
  platform: string
  arch: string
  launchPath: LaunchPath
  cwd: string
  /** The runtime's own configuration folder, when it has one. */
  configHome: string | null
  /** Whether the runtime treats the repository's own configuration as trusted (Codex). */
  trust: 'trusted' | 'untrusted' | 'not-applicable' | 'unknown'
  at: string
}

export interface RunSnapshot {
  schema: 1
  /** SHA-256 over every other field except `capturedAt`. */
  hash: string
  capturedAt: string
  bindingId: string
  policyVersion: number
  compilerVersion: number | null
  deployedAt: string | null
  instructions: { agentId: string; hash: string }[]
  skills: { id: string; hash: string }[]
  verificationOk: boolean | null
  orgPolicyHash: string
  configHash: string | null
  defaultModel: string | null
  agents: { id: string; model: string | null }[]
  pipeline: StageGate[]
  budgets: Budgets
}

export type AttemptCause = 'initial' | 'repair' | 'review_revision' | 'recovery'

/** A stage execution that was superseded by a later one; kept whole so reviewers see every try. */
export interface StageAttempt {
  id: string
  stage: StageRun
  /** 1-based, per stage. */
  ordinal: number
  cause: AttemptCause
  previousAttemptId: string | null
  /** Why this attempt was replaced. */
  supersededBy: Exclude<AttemptCause, 'initial'>
  archivedAt: string
}

export type ControlAction = 'pause' | 'resume' | 'review' | 'stop' | 'repair'
export type ControlRequestStatus = 'acknowledged' | 'completed' | 'rejected'

/** One operator intervention: who asked for what, why, and what the Tower did about it. */
export interface ControlRequest {
  requestId: string
  action: ControlAction
  actor: string
  actorId: string | null
  actorRole: string | null
  reason: string
  /** The run revision the operator was looking at, when they said. */
  expectedRevision: number | null
  stage: Stage | null
  attemptId: string | null
  requestedAt: string
  /** Set when the intent was durably recorded; until then the request is only pending in the client. */
  acknowledgedAt: string | null
  completedAt: string | null
  status: ControlRequestStatus
  /** Plain-language outcome, including what the Tower cannot confirm. */
  result: string
  revisionBefore: number
  revisionAfter: number
  fromStatus: RunStatus
  toStatus: RunStatus
  /** For stop: whether the runtime accepted the abort. It does not prove external processes ended. */
  runtime?: { acknowledged: boolean | null; unconfirmedSessions: string[] }
}

export interface RunControl {
  /** Increases on every control transition; requests may name the one they were based on. */
  revision: number
  /** `held`: an operator pause is in force, even while a review gate is pending. */
  pause: 'none' | 'requested' | 'held'
  requests: ControlRequest[]
  /** Set when the Tower restarted while this run was in flight. */
  recovery?: { at: string; previousStatus: RunStatus; interruptedStages: Stage[] }
}

/** How much of the pipeline a request needs. */
export type ScopeIntent = 'analysis' | 'plan' | 'change'

/** A time of day ("HH:MM", the Tower's local time) on some weekdays (0 = Sunday); no days means every day. */
export interface TriggerSchedule {
  time: string
  days: number[]
}

export type TriggerOutcome = 'started' | 'queued' | 'skipped' | 'refused'

/** Something other than a person at the UI that starts a run: a schedule or an inbound webhook. */
export interface RunTrigger {
  id: string
  bindingId: string
  name: string
  kind: 'schedule' | 'webhook'
  /** The task to run. A webhook's task may hold `{{name}}` placeholders its caller fills. */
  task: string
  scope?: ScopeIntent
  enabled: boolean
  schedule?: TriggerSchedule
  nextRunAt?: string | null
  /** Webhook only, and never sent to the UI. */
  tokenHash?: string
  /** Set on what the API returns in place of the hash. */
  hasToken?: boolean
  createdAt: string
  createdBy: string
  /** What happened the last time it fired. */
  last?: { at: string; outcome: TriggerOutcome; runId: string | null; detail: string } | null
}

export type RunSource = 'manual' | 'schedule' | 'webhook'

/** A run that was asked for while its repository was busy. */
export interface QueuedRun {
  id: string
  bindingId: string
  task: string
  scope?: ScopeIntent
  source: RunSource
  triggerId: string | null
  requestedBy: string
  requestedAt: string
}

export type TestOutcome = 'passed' | 'failed' | 'flaky' | 'skipped'
export type TestVerdict = 'flaky' | 'failing' | 'stable'

/** One test across a repository's recent runs. */
export interface TestHistoryEntry {
  identity: string
  suite: string
  name: string
  file: string | null
  verdict: TestVerdict
  /** Runs that reported this test. */
  runs: number
  passed: number
  failed: number
  /** Runs in which it both failed and passed (a retry went green). */
  flakyRuns: number
  /** Changes between passing and failing from one run to the next. */
  flips: number
  /** Newest first. */
  history: { runId: string; outcome: TestOutcome }[]
  /** The most recent run in which it did not simply pass. */
  lastFailedRunId: string | null
  meanDurationMs: number | null
}

/** The same failure, by fingerprint, seen across runs of one repository. */
export interface FailureCluster {
  fingerprint: string
  category: string
  title: string
  occurrences: number
  runs: number
  firstSeen: string
  lastSeen: string
  lastRunId: string
}

export interface TestHistory {
  /** False when the Tower has no evidence store (the JSON file store). */
  available: boolean
  runsConsidered: number
  runsWithResults: number
  totals: { tests: number; flaky: number; failing: number; stable: number }
  tests: TestHistoryEntry[]
  clusters: FailureCluster[]
}

export interface TriggersResponse {
  triggers: RunTrigger[]
  queue: QueuedRun[]
}

/** Which stages a run was given, and why; recorded so a narrow run is never unexplained. */
export interface RunScope {
  intent: ScopeIntent
  /** Stages created for the run, in pipeline order. */
  stages: Stage[]
  /** Enabled stages the request did not need. */
  skipped: Stage[]
  /** `default`: nothing in the request decided it, so the whole enabled pipeline runs. */
  source: 'auto' | 'override' | 'default'
  reason: string
  /** Words in the request that decided it. */
  matched: string[]
  /** Set when the request's ceiling leaves no compatible stage; the run must not start. */
  blocked?: string
}

export interface Run {
  id: string
  bindingId: string
  repositoryPath: string
  repositoryName: string
  policyVersion: number
  task: string
  status: RunStatus
  stages: StageRun[]
  /** Absent on runs recorded before stage selection existed; those ran every enabled stage. */
  scope?: RunScope
  /** When the run first passed 80% of its token budget, so the warning is recorded once. */
  budgetWarnedAt?: string | null
  /** Revisioned operator-control state; absent on runs recorded before controls existed. */
  control?: RunControl
  /** Absent on runs recorded before snapshots existed; those show provenance as unavailable. */
  snapshot?: RunSnapshot
  /** How the runtime was started for this run; absent when it could not be described. */
  launch?: LaunchContext
  /** Superseded stage attempts, oldest first. The current attempt is in `stages`. */
  attempts?: StageAttempt[]
  /** Approved repo-memory entries this run was shown; absent when none applied. */
  memory?: { ids: string[]; hash: string }
  repairs: RepairRecord[]
  escalation: Escalation | null
  startedAt: string
  endedAt: string | null
}

export type AuditKind =
  | 'allow'
  | 'deny'
  | 'review'
  | 'approval'
  | 'revocation'
  | 'deploy'
  | 'system'
  | 'error'
  | 'alert'
  /** Which stages a run was given, and why. */
  | 'scope'
  /** Token and cost accounting for a run. */
  | 'usage'
  /** A run budget warning or stop. */
  | 'budget'
  /** A runtime version prevents Tower-driven runs. */
  | 'runtime-version'
  /** A project trust observation changed between comparable readbacks. */
  | 'trust-change'
  /** The runtime reported a different model from the one requested. */
  | 'model-mismatch'

export interface AuditEvent {
  id: string
  at: string
  kind: AuditKind
  title: string
  detail: string
  bindingId: string | null
  runId: string | null
  stage: Stage | null
  policyVersion: number | null
  ruleId: string | null
  /** Who caused it: an API principal, "system" or "plugin". */
  actor?: string
  /** Canonical-serialisation version; absent on events from before identity fields were hashed. */
  v?: 2
  /** Identity as it stood when the action happened (names and roles can change later). */
  actorId?: string
  actorRole?: string
  /** Operator-supplied reason for a decision or intervention. */
  reason?: string
  /** Links the audit events produced by one request or control action. */
  correlationId?: string
  attemptId?: string
  /** Trace event or evidence ids this decision rests on; high-volume detail stays in the trace. */
  refs?: string[]
  /** Hash chain over the log; see server/audit.ts. */
  prevHash?: string
  hash?: string
}

export interface TowerState {
  bindings: Binding[]
  runs: Run[]
  audit: AuditEvent[]
  settings: {
    repositoryRoots: string[]
    /** Organisation-wide emergency deny; while set, no governed agent may use any tool. */
    emergencyDeny?: { reason: string; at: string; by: string } | null
    /** Artifact and trace retention. Audit history is never deleted automatically. */
    retention?: RetentionPolicy | null
    orgPolicy?: OrgPolicy | null
    webhooks?: Webhook[]
    /** Schedules and inbound webhooks that start runs. */
    triggers?: RunTrigger[]
    /** Runs waiting for their repository to be free, oldest first. */
    runQueue?: QueuedRun[]
    /** Hash of the org policy in force; a deployment made under a different one must be republished. */
    orgPolicyHash?: string
  }
  /** Sent by the API so the UI can spot deployments compiled by an older Tower. */
  compilerVersion?: number
  /** Full counts; `audit` and `runs` in a state response are only the recent window. */
  auditTotal?: number
  runTotal?: number
}

export interface ProviderModel {
  id: string
  provider: string
  name: string
}

export type Role = 'viewer' | 'reviewer' | 'owner' | 'admin'

export interface Principal {
  id: string
  name: string
  role: Role
}

export interface TokenInfo {
  id: string
  name: string
  role: Role
  createdAt: string
  /** Null: the token does not expire. */
  expiresAt?: string | null
  /** Null: never used. Recorded to within a few minutes. */
  lastUsedAt?: string | null
}

export interface AuditVerification {
  ok: boolean
  checked: number
  unchained: number
  problems: string[]
}

export type PolicyFileStatus =
  | {
      state: 'valid' | 'grace' | 'expired' | 'tampered' | 'unsigned'
      issuedAt?: string
      expiresAt?: string | null
    }
  | { state: 'missing' }

export interface StackDetection {
  stack: 'playwright' | 'karate' | 'mobile'
  label: string
  evidence: string[]
  skills: Record<string, string[]>
}

export interface GovernanceTemplate {
  id: string
  name: string
  description: string
  defaults: { testPath: string; command: string; stagingHost: string }
  /** The test stack whose skills it mounts, or null for work that fits any stack. */
  stack: 'playwright' | 'karate' | 'mobile' | null
  /** The pipeline stages it leaves enabled. */
  stages: Stage[]
  /** The values it asks the owner for. */
  fields: Array<'testPath' | 'command' | 'stagingHost'>
}

export interface ProbeResult {
  allowed: boolean
  layer: 'organisation' | 'binding' | 'opencode' | 'plugin' | 'allowed'
  ruleId: string
  detail: string
  target: string
  note?: string
}

export interface Metrics {
  windowDays: number
  generatedAt: string
  runs: {
    total: number
    byStatus: Record<string, number>
    meanMinutes: number | null
    meanRepairs: number | null
  }
  denials: { ruleId: string; count: number }[]
  escalations: { reason: string; count: number }[]
  reviewTurnaround: {
    decided: number
    waiting: number
    meanMinutes: number | null
    maxMinutes: number | null
  }
  autoReview: { pass: number; revise: number; fail: number; skipped: number }
  usage: {
    reportedRuns: number
    unreportedRuns: number
    totalTokens: number
    meanTokensPerRun: number | null
    reworkShare: number | null
    cost: number
    byStage: { stage: Stage; tokens: number }[]
    reworkRounds: { stage: Stage; rounds: number }[]
    scopes: { intent: string; runs: number }[]
    /** Usage not currently linked to a run; not all such usage is necessarily from manual sessions. */
    manual?: { sessions: number; messages: number; tokens: number; cost: number } | null
    /** Grouped by the binding's configured runtime; null when the Inspector is unavailable. */
    unattributedByRuntime?:
      | {
          runtime: DescribedRuntime | 'unknown'
          sessions: number
          messages: number
          tokens: number
          cost: number
        }[]
      | null
  }
  repositories: { name: string; runs: number; passed: number; denials: number }[]
  /** Per-day counts across the window, oldest first; absent from servers that predate the charts. */
  daily?: { date: string; runs: number; passed: number; failed: number; waiting: number }[]
  previous?: { runs: number; passed: number; finished: number }
}

export interface WebhookInfo {
  id: string
  format: Webhook['format']
  events: NotifyEvent[]
  host: string
  hasSecret: boolean
  createdAt: string
  createdBy: string
}

export interface WebhookDelivery {
  at: string
  webhookId: string
  event: string
  ok: boolean
  error?: string
}

export interface StaleBinding {
  bindingId: string
  repositoryName: string
  reasons: string[]
}

export interface RolloutOutcome {
  bindingId: string
  repositoryName: string
  ok: boolean
  policyVersion?: number
  error?: string
}

export interface DirectoryListing {
  dir: string
  dirs: { path: string; name: string; files: number }[]
  files: string[]
  truncated: boolean
  unavailable?: boolean
}

// --- Run Inspector: trace events ---------------------------------------------

export const TRACE_CATEGORIES = [
  'run',
  'stage',
  'session',
  'delegation',
  'tool',
  'policy',
  'command',
  'review',
  'control',
  'evidence',
  'capture',
  /** Tokens and cost the runtime reported for a stage or review session. */
  'usage',
] as const
export type TraceCategory = (typeof TRACE_CATEGORIES)[number]

export const TRACE_STATUSES = [
  'info',
  'started',
  'completed',
  'failed',
  'denied',
  'allowed',
  'interrupted',
  'unknown',
] as const
export type TraceStatus = (typeof TRACE_STATUSES)[number]

/** Where a trace event came from. `tower` events are Tower lifecycle; the rest are observed. */
export type TraceSource = 'tower' | 'plugin' | 'ingestion' | 'operator'

export interface TraceEvent {
  schema: 1
  /** Producer-generated, stable across retries. */
  eventId: string
  /** Server-assigned, strictly increasing; the pagination cursor. */
  seq: number
  source: TraceSource
  producerId: string
  producerSeq: number | null
  /** When the producer says it happened, and when the Tower durably received it. */
  sourceTime: string
  receivedAt: string
  bindingId: string | null
  runId: string | null
  attemptId: string | null
  sessionId: string | null
  parentSessionId: string | null
  callId: string | null
  /** Explicit causal link; never inferred from timestamps. */
  parentEventId: string | null
  category: TraceCategory
  status: TraceStatus
  tool: string | null
  target: string | null
  agentId: string | null
  ruleId: string | null
  /** Hash of the policy file in force when a decision was made. */
  policyHash: string | null
  exitCode: number | null
  summary: string
  /** Redacted and bounded; large content lives in artifacts. */
  payload: Record<string, unknown> | null
  redaction: { applied: boolean; markers: number; policy: number }
  artifactIds: string[]
  /** Set while the owning run/attempt cannot yet be determined (manual sessions). */
  unresolved: boolean
}

// --- Run Inspector: durable audit queries ------------------------------------

export interface AuditRecord extends AuditEvent {
  /** Position in the durable log; the pagination cursor. */
  seq: number
}

export interface AuditFilter {
  actor?: string
  bindingId?: string
  runId?: string
  kind?: AuditKind
  ruleId?: string
  stage?: Stage
  /** Filters only against launch context recorded on the associated run. */
  runtime?: DescribedRuntime | 'unknown'
  launchPath?: LaunchPath | 'unknown'
  /** Inclusive ISO bounds on `at`. */
  from?: string
  to?: string
  /** Substring over title and detail. */
  text?: string
}

export interface AuditPage {
  events: AuditRecord[]
  /** Pass as `cursor` for the next (older) page; null when exhausted. */
  nextCursor: number | null
  total: number
}

export interface AuditCheckpoint {
  seq: number
  id: string
  hash: string
  at: string
}

export interface AuditVerificationReport {
  ok: boolean
  /** Hash-chained events examined in the requested range. */
  checked: number
  /** Legacy events without a hash, before the chain began. */
  unchained: number
  problems: string[]
  range: { fromSeq: number; toSeq: number } | null
  /** Sequence gaps inside the range: rows that were removed from storage. */
  missingRanges: { fromSeq: number; toSeq: number }[]
  /** True when the log's first event points at a predecessor that is no longer stored (older trimming). */
  retentionBoundary: boolean
  /** Newest event of the whole log. A hash chain cannot show that newer events were deleted, so compare this with a previously trusted export. */
  head: AuditCheckpoint | null
  total: number
}

// --- Run Inspector: trace queries ---------------------------------------------

export interface TraceFilter {
  attemptId?: string
  category?: TraceCategory
  status?: TraceStatus
  agentId?: string
  tool?: string
  sessionId?: string
  from?: string
  to?: string
  text?: string
  /** Failed, denied, interrupted, non-zero exit, or capture problems. */
  attention?: boolean
}

export interface TracePage {
  events: TraceEvent[]
  /** `seq` of the last event returned; pass as `after` for the next page. */
  nextAfter: number | null
  hasMore: boolean
}

export interface ProducerHealth {
  producerId: string
  received: number
  lastReceivedAt: string
  lastProducerSeq: number | null
  declaredLostRanges: number
  unexplainedGaps: number
}

export interface TraceCoverage {
  /** Set when part of this run’s trace was removed under the retention policy. */
  retention?: TraceRetentionBoundary | null
  total: number
  firstSeq: number | null
  lastSeq: number | null
  byCategory: Record<string, number>
  /** Permitted calls with a request but no recorded completion. */
  incompleteCalls: { callId: string; tool: string | null; target: string | null; sessionId: string | null }[]
  unresolved: number
  producers: {
    producerId: string
    received: number
    /** Missing producer sequence numbers between the first and last received, not explained by the producer. */
    gaps: { from: number; to: number }[]
    declaredLost: { from: number; to: number; reason: string }[]
  }[]
  /** Statements about what these numbers cannot prove. */
  caveats: string[]
}

export interface RunDetail {
  run: Run
  /** False when the Tower runs on the JSON store and cannot capture traces. */
  inspector: boolean
  events: number | null
  coverage: TraceCoverage | null
  storage: { durable: boolean; degraded: boolean; lastError: string | null; lastErrorAt: string | null }
}

export interface RunSnapshotResponse {
  available: boolean
  snapshot?: RunSnapshot
  /** Approved repo-memory this run was shown; null when none applied. */
  memory?: { hash: string; total: number; entries: RepoMemoryEntry[] } | null
  reason?: string
}

export interface RunAttemptsResponse {
  attempts: StageAttempt[]
  current: StageRun[]
}

/** What a control endpoint answers: the run as it now stands and the request that was recorded. */
export interface ControlOutcome {
  run: Run
  request: ControlRequest
  /** True when this was a retry of a request the Tower had already handled. */
  replay: boolean
}

// --- Run Inspector: test evidence, artifacts and failures ----------------------

export const TEST_STATUSES = ['passed', 'failed', 'skipped', 'errored', 'timedOut', 'interrupted'] as const
export type TestStatus = (typeof TEST_STATUSES)[number]
export type TestErrorKind = 'assertion' | 'error' | 'unknown'

/** One thing a test attached. It is either linked to a stored artifact or recorded as missing, never dropped. */
export interface TestAttachment {
  name: string
  contentType: string | null
  role: string | null
  artifactId: string | null
  /** Why there is no artifact: the report named a file that was never supplied. */
  missing: string | null
}

export interface TestResult {
  id: string
  executionId: string
  runId: string
  attemptId: string | null
  suite: string
  name: string
  file: string | null
  project: string | null
  browser: string | null
  parameters: Record<string, string> | null
  /** Hash of project, suite, name and parameters: the same test across retries and attempts. */
  identity: string
  retry: number
  status: TestStatus
  durationMs: number | null
  errorMessage: string | null
  errorStack: string | null
  errorKind: TestErrorKind
  stdout: string | null
  attachments: TestAttachment[]
}

export type EvidenceFormat = 'generic' | 'junit' | 'playwright'

export interface TestExecution {
  id: string
  runId: string
  attemptId: string | null
  framework: string
  format: EvidenceFormat
  formatVersion: string
  parserVersion: string
  source: 'manual' | 'producer'
  importedBy: string
  importedAt: string
  receiptId: string
  counts: Record<TestStatus, number> & { total: number }
}

export type ArtifactAvailability = 'available' | 'expired' | 'missing'

export interface ArtifactRecord {
  id: string
  bindingId: string
  runId: string
  attemptId: string | null
  executionId: string | null
  testResultId: string | null
  /** A name safe to display; never used as a path. */
  name: string
  mime: string
  size: number
  /** Hash of the bytes the Tower actually kept (after any redaction). */
  sha256: string
  /** Hash of the bytes as the producer sent them, when that differs or was supplied. */
  originalSha256: string | null
  origin: 'upload' | 'inline' | 'local' | 'tower'
  redaction: { applied: boolean; markers: number; policy: number }
  availability: ArtifactAvailability
  createdAt: string
  createdBy: string
  retainUntil: string | null
  expiredAt: string | null
}

export type FailureCategory =
  | 'test_assertion'
  | 'test_environment'
  | 'agent_execution'
  | 'policy_denial'
  | 'tower_system'
  | 'evidence_ingestion'
  | 'unknown'

export interface FailureRecord {
  id: string
  runId: string
  attemptId: string | null
  category: FailureCategory
  severity: 'high' | 'medium' | 'low'
  /** Groups similar observations within one repository; it does not merge retries or prove flakiness. */
  fingerprint: string
  fingerprintVersion: number
  title: string
  /** What the evidence directly shows. */
  observation: string
  /** What is merely suggested by it, or null when nothing is inferred. */
  inference: string | null
  source: 'test' | 'command' | 'stage' | 'policy' | 'capture' | 'ingestion'
  executionId: string | null
  resultId: string | null
  eventId: string | null
  /** A later attempt passed the same test and the required reviews are in. */
  resolution: 'open' | 'verified_pending_review' | 'resolved'
  resolvedBy: { attemptId: string; resultId: string } | null
  /** A command failure that structured test evidence has since explained. */
  refinedBy: string | null
  at: string
}

export interface IngestionReceipt {
  id: string
  runId: string
  attemptId: string | null
  format: EvidenceFormat
  producer: string
  idempotencyKey: string | null
  payloadHash: string
  parserVersion: string
  outcome: 'accepted' | 'rejected'
  reason: string | null
  accepted: number
  rejected: number
  executionId: string | null
  receivedAt: string
  /** The run as it stood when the evidence arrived, so late evidence is never read as earlier. */
  context: {
    runStatus: RunStatus
    runEnded: boolean
    reviewsAtReceipt: { stage: Stage; autoReview: string | null; human: string | null }[]
  }
  warnings: string[]
}

export interface TestListResponse {
  executions: TestExecution[]
  results: TestResult[]
  hasMore: boolean
}

export interface FailureListResponse {
  failures: FailureRecord[]
  reach: Record<string, { runs: number; occurrences: number }>
}

export interface ArtifactView extends ArtifactRecord {
  /** Whether the bytes on disk still match the recorded hash. */
  integrity: 'intact' | 'mismatch' | 'not_kept'
}

export interface ImportOutcome {
  receipt: IngestionReceipt
  execution: TestExecution | null
  replay: boolean
}

export interface ProducerCredentialInfo {
  id: string
  label: string
  runId: string
  attemptId: string | null
  createdBy: string
  createdAt: string
  expiresAt: string
  revokedAt: string | null
}

export interface RetentionPolicy {
  /** Days to keep artifact bytes; null keeps them until an administrator says otherwise. */
  artifactDays: number | null
  /** Days to keep a finished run’s trace events; null keeps them. */
  traceDays: number | null
  updatedAt: string
  updatedBy: string
  reason: string
}

export interface TraceRetentionBoundary {
  deleted: number
  /** Events received before this moment were removed. */
  before: string
  at: string
}

// --- Usage and run ledger ---------------------------------------------------

export interface StageUsage {
  stage: Stage
  /** The first attempt. */
  work: Usage
  /** Every later attempt: review revisions and repairs. */
  rework: Usage
  /** The independent reviews of this stage, every round. */
  review: Usage
  attempts: number
  reviewRounds: number
  contextEstimatedTokens: number
}

export interface RunUsageSummary {
  /** False when the runtime reported no usage at all, so the totals mean "unknown", not "free". */
  reported: boolean
  total: Usage
  totalTokens: number
  byStage: StageUsage[]
  workTokens: number
  reworkTokens: number
  reviewTokens: number
  /** Share of all tokens spent on later attempts and reviews of rework rounds; null when nothing was reported. */
  reworkShare: number | null
  contextEstimatedTokens: number
}

export type LedgerKind = 'scope' | 'attempt' | 'review' | 'budget' | 'control' | 'escalation'

export interface LedgerEntry {
  at: string
  kind: LedgerKind
  stage: Stage | null
  title: string
  detail: string
  /** Tokens the runtime reported for this entry; null when it reported none. */
  tokens: number | null
  /** Estimated tokens of context sent (attempts only). */
  contextTokens: number | null
}

export interface RunLedger {
  runId: string
  task: string
  status: RunStatus
  scope: RunScope | null
  usage: RunUsageSummary
  entries: LedgerEntry[]
}

export interface RepoMemoryEntry {
  id: string
  bindingId: string
  kind: 'command' | 'convention' | 'flaky_test' | 'finding' | 'note'
  content: string
  sourceRunId: string | null
  evidenceRef: string | null
  status: 'proposed' | 'approved' | 'rejected'
  createdAt: string
  expiresAt: string | null
  decidedBy: string | null
}

/** What one runtime can back for a repository, per launch path, and whether its workflow matches the others. */
export interface RuntimeCoverageRow {
  runtime: RuntimeId
  bindingId: string | null
  status: BindingStatus | null
  policyVersion: number | null
  inSync: boolean | null
  verification: { ok: boolean; mode: string; problems: string[]; checkedAt: string; version: string | null } | null
  guarantees: { guarantee: GuaranteeId; title: string; tower: Level; manual: Level }[]
  needsTowerRun: GuaranteeId[]
  unavailable: GuaranteeId[]
}

export interface RuntimeCoverageAnswer {
  reference: { bindingId: string; runtime: RuntimeId; sharedHash: string }
  runtimes: RuntimeCoverageRow[]
}

/** The outcome of asking a runtime what it has: distinguishes an empty account from a failed lookup. */
export interface DiscoveryResult<T> {
  status: 'found' | 'none' | 'failed' | 'unsupported'
  items: T[]
  error?: string
  checkedAt: string
}
