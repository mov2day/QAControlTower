import {
  DEFAULT_RUNTIME,
  LEVELS,
  type Binding,
  type DescribedRuntime,
  type GuaranteeId,
  type LaunchPath,
  type Level,
} from '../../src/types.js'

/**
 * What the Tower may say about each runtime, per launch path, as data. A level above `proposed` names the
 * evidence it rests on, and `verified` is held only for the versions that evidence covered: on any other
 * version it reads as `configured`. See final plan section 2.
 */

export const GUARANTEES: Record<GuaranteeId, { title: string; mechanism: string }> = {
  G1: { title: 'Sandbox for the whole session', mechanism: 'operating-system sandbox' },
  G2: { title: 'Sandbox per stage', mechanism: 'a separate session or thread per stage' },
  G3: { title: 'Tool calls refused before they run', mechanism: 'plugin, hooks or approvals' },
  G4: { title: 'Which tool calls the refusal does not see', mechanism: 'stated per runtime' },
  G5: { title: 'Stage order and review gates', mechanism: 'Tower orchestration or hooks' },
  G6: { title: 'Execute decided by real exit codes, under the stage sandbox', mechanism: 'Tower executor' },
  G7: { title: 'Independent reviewer, and the model that actually ran', mechanism: 'separate session' },
  G8: { title: 'Readback at publish', mechanism: "the runtime's own resolved configuration" },
  G9: { title: 'Configuration of a running session observed', mechanism: 'session hook or driver' },
  G10: { title: 'Untrusted web content quarantined', mechanism: 'readers with no repository authority' },
  G11: { title: 'Correlated trace and usage', mechanism: 'driver events and hooks' },
}

export interface CapabilityEntry {
  runtime: DescribedRuntime
  path: LaunchPath
  guarantee: GuaranteeId
  level: Level
  /** Only on these platforms; absent means every platform. */
  platforms?: NodeJS.Platform[]
  /** `verified` holds only on these versions; absent means the level does not depend on the version. */
  versions?: string[]
  note: string
  evidence: string | null
}

const OPENCODE_VERIFIED = ['1.18.23', '1.19.3']
const CODEX_VERIFIED = ['0.165.0']
const CLAUDE_CODE_VERIFIED = ['2.1.310', '2.1.316']
const entry = (
  runtime: DescribedRuntime,
  path: LaunchPath,
  guarantee: GuaranteeId,
  level: Level,
  note: string,
  evidence: string | null = null,
  extra: Partial<CapabilityEntry> = {},
): CapabilityEntry => ({ runtime, path, guarantee, level, note, evidence, ...extra })

export const CAPABILITIES: CapabilityEntry[] = [
  // OpenCode: the compiled permissions and the plugin. No operating-system sandbox.
  entry('opencode', 'tower', 'G1', 'not-available', 'Permissions and the plugin, not an OS sandbox.'),
  entry('opencode', 'tower', 'G2', 'not-available', 'Permissions and the plugin, not an OS sandbox.'),
  entry(
    'opencode',
    'tower',
    'G3',
    'verified',
    'The plugin refuses a call before it runs.',
    'pnpm verify:run',
    {
      versions: OPENCODE_VERIFIED,
    },
  ),
  entry(
    'opencode',
    'tower',
    'G4',
    'configured',
    'The plugin sees every built-in tool call; it does not see what a permitted shell command does.',
    'server/assets/control-tower/core.js evaluateToolCall',
  ),
  entry(
    'opencode',
    'tower',
    'G5',
    'verified',
    'The Tower holds each stage at its gate.',
    'pnpm verify:gate',
    {
      versions: OPENCODE_VERIFIED,
    },
  ),
  entry(
    'opencode',
    'tower',
    'G6',
    'proposed',
    'Exit codes come from the transcript; commands are not yet run in a sandboxed executor.',
  ),
  entry(
    'opencode',
    'tower',
    'G7',
    'configured',
    'Publishing refuses a reviewer on a reviewed model; the model that ran is not checked.',
    'server/policy.ts validateReviewSetup',
  ),
  entry(
    'opencode',
    'tower',
    'G8',
    'verified',
    'Read back with `opencode debug agent`.',
    'pnpm verify:deploy',
    {
      versions: OPENCODE_VERIFIED,
    },
  ),
  entry(
    'opencode',
    'tower',
    'G9',
    'configured',
    'The Tower started the session and reads its transcript.',
    'server/runtime/opencode.ts',
  ),
  entry(
    'opencode',
    'tower',
    'G10',
    'verified',
    'Quarantined web reader. Network rules match the parsed host, scheme, port and path, not the URL text. A redirect OpenCode follows inside its own fetch is not re-checked by the plugin.',
    'pnpm verify:web',
    {
      versions: OPENCODE_VERIFIED,
    },
  ),
  entry(
    'opencode',
    'tower',
    'G11',
    'configured',
    'Checked against one live run.',
    'docs/run-inspector-runtime.md',
  ),
  entry('opencode', 'manual', 'G1', 'not-available', 'Permissions and the plugin, not an OS sandbox.'),
  entry('opencode', 'manual', 'G2', 'not-available', 'Permissions and the plugin, not an OS sandbox.'),
  entry(
    'opencode',
    'manual',
    'G3',
    'configured',
    'Same plugin as Tower-driven runs; tested with scripted sessions.',
    'server/plugin.test.ts',
  ),
  entry(
    'opencode',
    'manual',
    'G5',
    'configured',
    'The plugin gates delegations; tested with scripted sessions.',
    'server/plugin.test.ts',
  ),
  entry(
    'opencode',
    'manual',
    'G8',
    'configured',
    'Publish-time readback; a later session is not re-read.',
    'server/deploy.ts verifyAgent',
  ),
  entry('opencode', 'manual', 'G9', 'not-available', 'A plain session is not inspected.'),

  // Claude Code, Tower-driven: the person's `claude` CLI on their own login (phase 3b, revised). Live evidence
  // from server/runtime/claude-code/live.test.ts on macOS with Claude Code 2.1.310, 31 Oct 2026.
  entry(
    'claude-code',
    'tower',
    'G1',
    'not-available',
    'Only Execute commands run in the Tower sandbox; the session itself has no OS sandbox.',
  ),
  entry(
    'claude-code',
    'tower',
    'G2',
    'not-available',
    'Only Execute commands run in the Tower sandbox; the session itself has no OS sandbox.',
  ),
  entry(
    'claude-code',
    'tower',
    'G3',
    'verified',
    'Command hooks ask the Tower before each call: a write outside the allowlist was refused and recorded, and a hook process that could not run blocked its call (onFailure "block"). Claude Code’s own deny rules from the same compiler run first. Not run on other platforms, which therefore have no entry.',
    'server/runtime/claude-code/live.test.ts (31 Oct 2026)',
    { platforms: ['darwin'], versions: CLAUDE_CODE_VERIFIED },
  ),
  entry(
    'claude-code',
    'tower',
    'G4',
    'configured',
    'Hooks fired for every built-in and MCP call seen live; a tool the Tower does not know is refused. What an allowed command does is seen only through the Execute sandbox. Failing closed rests on Claude Code honouring onFailure "block" (2.1.310 does; 2.1.114 did not).',
    'server/runtime/claude-code/live.test.ts (31 Oct 2026)',
  ),
  entry(
    'claude-code',
    'tower',
    'G5',
    'verified',
    'Tower orchestration: a run stopped at the blocking plan gate until a person approved it; an assertion change paused a run with the gate off; a stage out of review rounds stopped for a person.',
    'CT_RUNTIME=claude-code pnpm verify:gate, verify:review, verify:autoreview (31 Oct 2026)',
    { platforms: ['darwin'], versions: CLAUDE_CODE_VERIFIED },
  ),
  entry(
    'claude-code',
    'tower',
    'G6',
    'verified',
    'The Executer had only the Tower’s run_command (no Bash); a failing test was recorded with its real exit code from the seatbelt executor.',
    'server/runtime/claude-code/live.test.ts (31 Oct 2026); server/runtime/executor.test.ts',
    { platforms: ['darwin'], versions: CLAUDE_CODE_VERIFIED },
  ),
  entry(
    'claude-code',
    'tower',
    'G7',
    'configured',
    'With this machine’s alias remaps in its environment and settings, modelUsage showed the bound full model id on every stage; a stage on another model fails. The reviewer ran live on its own model (claude-sonnet-5-5 reviewing claude-haiku-5-5); no stage was caught on another model live.',
    'server/runtime/claude-code/live.test.ts; CT_RUNTIME=claude-code pnpm verify:autoreview (31 Oct 2026)',
  ),
  entry(
    'claude-code',
    'tower',
    'G8',
    'configured',
    'Static check of the files the Tower wrote; no runtime readback.',
    'server/runtime/claude-code/verify.ts',
  ),
  entry(
    'claude-code',
    'tower',
    'G9',
    'configured',
    "The driver keeps each session's system/init (model, tools, MCP servers, key source) and its hook runs.",
    'server/runtime/claude-code/live.test.ts (31 Oct 2026)',
  ),
  entry(
    'claude-code',
    'tower',
    'G11',
    'configured',
    'Tokens and cost from each stage’s modelUsage, measured live; "unknown" when absent. Denials and command exit codes reach the Run Inspector at the end of each stage; calls that were allowed are not on its timeline.',
    'server/runtime/claude-code/live.test.ts; CT_RUNTIME=claude-code pnpm verify:inspector (31 Oct 2026)',
  ),
  // Claude Code, manual sessions: the in-repo hook (phase 4). Live evidence from
  // server/runtime/claude-code/manual-live.test.ts on macOS with Claude Code 2.1.310, 31 Oct 2026.
  entry(
    'claude-code',
    'manual',
    'G1',
    'not-available',
    'A session a person starts has no OS sandbox from the Tower.',
  ),
  entry(
    'claude-code',
    'manual',
    'G3',
    'verified',
    'The hook in .claude/settings.json decides each call with the shared core: an edit outside the agent’s allowlist was refused and recorded in a plain `claude` session. It fails closed (exit 2) when the policy is missing, and refuses everything when the policy is edited.',
    'server/runtime/claude-code/manual-live.test.ts (31 Oct 2026); manual-hook.test.ts',
    { platforms: ['darwin'], versions: CLAUDE_CODE_VERIFIED },
  ),
  entry(
    'claude-code',
    'manual',
    'G4',
    'configured',
    'Claude Code checks its own deny rules (compiled from the same policy) before hooks, so those refusals hold but are not recorded. A tool the hook does not know is refused. What an allowed Bash command does is not seen.',
    'server/runtime/claude-code/manual-live.test.ts (31 Oct 2026)',
  ),
  entry(
    'claude-code',
    'manual',
    'G5',
    'verified',
    'Stage order on the Agent tool: the planner was refused before research had run, and research was recorded when its background subagent stopped. Review prompts, rework briefs, /approve, /reject and /scope were exercised with recorded hook inputs, not live.',
    'server/runtime/claude-code/manual-live.test.ts (31 Oct 2026); manual-hook.test.ts',
    { platforms: ['darwin'], versions: CLAUDE_CODE_VERIFIED },
  ),
  entry(
    'claude-code',
    'manual',
    'G7',
    'configured',
    'Agent files name full model ids; a session with CLAUDE_CODE_SUBAGENT_MODEL set is flagged "reviewer independence not guaranteed". The model each subagent ran on is not checked.',
    'server/assets/control-tower/claude-hook.mjs observeSession',
  ),
  entry(
    'claude-code',
    'manual',
    'G10',
    'configured',
    'The hook keeps WebFetch and WebSearch to the quarantined web-reader and warns the session when fetched content looks like instructions. Claude Code does not let a hook rewrite what a built-in tool returned, so the content is not sanitised as in OpenCode. The hook matches the parsed URL; the compiled `WebFetch(domain:...)` rules, including `*.domain`, were checked live on 2.1.316 (a wildcard allowed subdomains and refused the bare domain).',
    'server/runtime/claude-code/manual-hook.test.ts',
  ),
  entry(
    'claude-code',
    'manual',
    'G8',
    'configured',
    'Static check of the files the Tower wrote; a disableAllHooks in .claude/settings.local.json fails the check.',
    'server/runtime/claude-code/verify.ts',
  ),
  entry(
    'claude-code',
    'manual',
    'G9',
    'configured',
    'SessionStart records the agent the session started as, the settings files present (and any disableAllHooks), and model overrides from the environment and settings. It reads the files on disk, so a session started with --setting-sources may not have loaded all of them; Claude Code does not report the model there.',
    'server/runtime/claude-code/manual-live.test.ts (31 Oct 2026); scripts/spikes/claude-manual-hooks-spike.mjs (P8)',
  ),
  entry(
    'claude-code',
    'manual',
    'G11',
    'configured',
    'Tool calls, delegations, stage results and exit codes of failing commands (parsed from "Exit code N"; otherwise unknown) go to the Tower through the hook’s outbox. Tokens are not reported to hooks.',
    'server/runtime/claude-code/manual-hook.test.ts',
  ),

  // Codex, Tower-driven: the app-server driver (phase 3c). Evidence from Codex 0.165.0 on macOS only.
  entry(
    'codex',
    'tower',
    'G1',
    'configured',
    'A read-only permission profile with the secrets denied is passed on every turn; in a model turn it refused secret reads and writes, but Codex does not report those refusals, so the Tower cannot record them.',
    'scripts/spikes/codex-approval-spike.mjs (P2 D, E), adapters-scoping.md §15.1',
    { platforms: ['darwin'] },
  ),
  entry(
    'codex',
    'tower',
    'G2',
    'configured',
    "One thread per stage, each turn under its own agent's profile. An app-server probe found the explicit per-turn profile inherited by subagents with gpt-5.6-luna and gpt-6-luna; broader paths and platforms remain unverified.",
    'server/runtime/codex/driver.test.ts, scripts/spikes/codex-turn-profile-subagent.mjs, adapters-scoping.md §27',
    { platforms: ['darwin'] },
  ),
  entry(
    'codex',
    'tower',
    'G3',
    'verified',
    'Every file edit asks; the Tower decides each path and records refusals. Commands ask only to leave the sandbox, and are always declined.',
    'scripts/spikes/codex-driver-live.ts (I3), server/runtime/codex/driver.test.ts',
    { platforms: ['darwin'], versions: CODEX_VERIFIED },
  ),
  entry(
    'codex',
    'tower',
    'G4',
    'configured',
    'Commands the sandbox permits run without asking, and commands it refuses are not reported. Read rules therefore come from the sandbox, not from approvals.',
    'scripts/spikes/codex-approval-spike.mjs (P2), adapters-scoping.md §15.1',
    { platforms: ['darwin'] },
  ),
  entry(
    'codex',
    'tower',
    'G6',
    'verified',
    "Execute runs allowlisted commands through a Tower tool in Codex's sandbox (command/exec); the model's own shell never decides it.",
    'server/runtime/executor.test.ts (codex-command-exec), scripts/spikes/codex-driver-live.ts (E1)',
    { platforms: ['darwin'], versions: CODEX_VERIFIED },
  ),
  entry('codex', 'tower', 'G8', 'proposed', 'config/read with origins, as a publish-time snapshot.'),
  // Codex manual sessions: files from phase 3d. Nothing here was tested in a Codex front end yet (P6).
  entry(
    'codex',
    'tower',
    'G5',
    'verified',
    'Tower orchestration: a run stopped at the blocking plan gate until a person approved it; an assertion change paused a run with the gate off; a stage out of review rounds stopped for a person.',
    'CT_RUNTIME=codex pnpm verify:gate, verify:review, verify:autoreview (31 Oct 2026)',
    { platforms: ['darwin'], versions: CODEX_VERIFIED },
  ),
  entry(
    'codex',
    'tower',
    'G7',
    'configured',
    'The reviewer ran live on its own model (gpt-5.6-luna reviewing gpt-6-luna). The model each turn ran on is not checked.',
    'CT_RUNTIME=codex pnpm verify:autoreview (31 Oct 2026)',
  ),
  entry(
    'codex',
    'tower',
    'G11',
    'configured',
    'Thread, turn and item ids and token counts from the driver; cost is not reported.',
    'scripts/spikes/codex-driver-live.ts',
    { platforms: ['darwin'] },
  ),
  entry(
    'codex',
    'manual',
    'G1',
    'configured',
    'From .codex/ files once the person trusts the project. In a `codex exec` session in a trusted project, Codex refused the secret read and a write outside the repository, and the network was off; untrusted, the secret was readable (0.165.0, macOS). The Codex app and IDE are not tested yet (P6), so this stays configured. Temporary folders stay writable, and a person can launch with other flags.',
    'scripts/spikes/codex-manual-trust.ts (31 Oct 2026); server/runtime/codex/materializer.live.test.ts',
  ),
  entry(
    'codex',
    'manual',
    'G2',
    'not-available',
    'One sandbox per session. In a macOS probe, a subagent configured read-only inherited the workspace-write parent sandbox and wrote a file; hooks do not change the sandbox.',
    'scripts/spikes/codex-subagent-sandbox.ts (P4); adapters-scoping.md §25',
  ),
  entry(
    'codex',
    'manual',
    'G3',
    'not-available',
    'Approval requests go to the person, not the Tower; hooks would come in phase 7.',
  ),
  entry('codex', 'manual', 'G5', 'not-available', 'Needs hooks (phase 7).'),
  entry('codex', 'manual', 'G7', 'not-available', 'One session; no independent reviewer runs.'),
  entry(
    'codex',
    'manual',
    'G8',
    'configured',
    "Publish-time snapshot from config/read with each key's origin and layer hash; a later session may differ, and an untrusted project reads as not enforced.",
    'server/runtime/codex/readback.live.test.ts',
  ),
  entry(
    'codex',
    'manual',
    'G9',
    'not-available',
    'Not inspectable until a session-start hook is trusted (phase 7).',
  ),
  entry(
    'codex',
    'manual',
    'G10',
    'not-available',
    'Web search and the network are off; there is no quarantined reader in a Codex session. Codex can limit a sandboxed command to named hosts (experimental network_proxy feature, checked 22 November 2026 on 0.165.0, macOS), which the Tower does not use yet.',
    'scripts/spikes/codex-network-allowlist.mjs',
  ),
]

export const levelRank = (level: Level) => LEVELS.indexOf(level)

export interface LevelQuery {
  platform?: NodeJS.Platform
  /** The installed runtime version; null when unknown. */
  version?: string | null
}

export interface ResolvedLevel {
  level: Level
  entry: CapabilityEntry | null
  /** Why the level is lower than the entry's, if it is. */
  capped?: string
}

/** The level that holds here. No entry means not available; `verified` on an unverified version is `configured`. */
export function levelOf(
  runtime: DescribedRuntime,
  path: LaunchPath,
  guarantee: GuaranteeId,
  { platform = process.platform, version = null }: LevelQuery = {},
): ResolvedLevel {
  const found = CAPABILITIES.find(
    (candidate) =>
      candidate.runtime === runtime &&
      candidate.path === path &&
      candidate.guarantee === guarantee &&
      (!candidate.platforms || candidate.platforms.includes(platform)),
  )
  if (!found) return { level: 'not-available', entry: null }
  if (found.level === 'verified' && found.versions && (!version || !found.versions.includes(version))) {
    return {
      level: 'configured',
      entry: found,
      capped: `Verified on ${found.versions.join(', ')} only; this is ${version ?? 'an unknown version'}.`,
    }
  }
  return { level: found.level, entry: found }
}

export interface RequirementContext extends LevelQuery {
  /** Ids of the sandboxed executors that passed their self-test on this machine. */
  executors: string[]
}

/** One sentence per required guarantee the binding's runtime cannot back on Tower-driven runs. */
export function requirementProblems(
  binding: Pick<Binding, 'runtime' | 'requiredGuarantees'>,
  context: RequirementContext,
): string[] {
  const runtime = binding.runtime ?? DEFAULT_RUNTIME
  const problems: string[] = []
  for (const guarantee of binding.requiredGuarantees ?? []) {
    const { level, capped } = levelOf(runtime, 'tower', guarantee, context)
    const title = `${guarantee} (${GUARANTEES[guarantee].title.toLowerCase()})`
    if (level !== 'verified') {
      problems.push(
        `${title} is required, but on ${runtime} it is ${level.replace('-', ' ')}.${capped ? ` ${capped}` : ''}`,
      )
    }
    if (guarantee === 'G6' && context.executors.length === 0) {
      problems.push(
        `${title} is required, but this machine has no sandboxed executor, so Execute cannot run.`,
      )
    }
  }
  return problems
}
