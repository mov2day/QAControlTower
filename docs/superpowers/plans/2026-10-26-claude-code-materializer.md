# Claude Code materializer (phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A binding with `runtime: 'claude-code'` compiles to Claude Code's own configuration (subagent files, settings, commands, skills, signed policy), is written into the repository without touching the user's own files, and is checked statically. Such a binding cannot be published as runnable until the enforcement hook exists (phase 4).

**Architecture:** First split `compile.ts` into a runtime-neutral `server/policy.ts` and an OpenCode-only `server/runtime/opencode-compile.ts`, proving by golden hashes that OpenCode output is byte-identical. Then add `server/runtime/claude-code/` with a pure compiler, a safe settings merger, a static verifier and a `ClaudeCodeMaterializer`. The pure compile result is the same object phase 3 hands to the Agent SDK at launch (`agents`, `settings`), so manual sessions (files) and Tower-driven runs (options) cannot drift.

**Tech Stack:** TypeScript (ESM, `.js` suffixes), vitest, zod. No new dependencies.

**Spec:** [docs/adapters-scoping.md](../../adapters-scoping.md) sections 3, 5, 6, 11 (live findings in 11.0).

## Global Constraints

- **OpenCode output is byte-identical.** `compileConfig`, `compilePluginPolicy`, the deployed `.opencode/**` files and `COMPILER_VERSION` (12) do not change. A golden-hash test, written before any code moves, proves it.
- All 786 existing tests stay green at the end of every task; moved code keeps its tests.
- Minimum supported Claude Code is `MIN_CLAUDE_CODE_VERSION = '2.1.310'` (the version the live spike ran on; `onFailure: "block"` does not exist on 2.1.114).
- The user's files are never overwritten: an existing `.claude/settings.json` is merged, an existing `.claude/agents/<id>.md` that the Tower did not write is refused, invalid JSON is refused. Everything the Tower writes is listed in `.claude/control-tower/managed.json`.
- Per-agent path and command scoping is **not** expressible in Claude Code agent files (`disallowedTools` entries with patterns remove the whole tool). Phase 2 compiles tool-level restrictions and session-wide deny rules; fine-grained rules stay in the signed policy for the phase 4 hook.
- Claude Code runs only Claude models: a `provider/model` id for another vendor is a publish-blocking problem.
- No second runtime is runnable yet: the Claude Code driver is a stub that throws "arrives in phase 3".
- Commit per task on `run-inspector-phase1`, messages with no co-author or "generated with" line.

## Review Focus

1. A user's existing `.claude/settings.json` keys and agent files survive deploy, redeploy and revoke untouched; an unparseable settings file stops the deploy instead of being replaced (Tasks 5, 7).
2. Deploying twice yields identical files apart from the signature window (Tasks 5, 7).
3. A model Claude Code cannot run (`openai/gpt-5.6`) and a reviewer on the same model as a reviewed stage both block publishing (Task 6).
4. Only the orchestrator receives an `Agent(...)` delegation allowlist; any other agent that can delegate is flagged as relying on the hook (Tasks 4, 6).
5. The signed policy's secret is denied to every agent's read tools, git-ignored and written with mode 0600 (Task 7).
6. The OpenCode golden hashes do not move across the split (Task 1).

---

### Task 1: Characterize, then split `compile.ts`

**Files:**

- Create: `server/policy.ts`, `server/runtime/opencode-compile.ts`, `server/runtime/compile-golden.test.ts`
- Delete: `server/compile.ts` (after its contents move); update imports in `server/{deploy,probe,rollout,index}.ts`, `server/runtime/{types,opencode}.ts`, `server/{templates,rollout,policy-bundle,plugin,org-policy,mcp,compile}.test.ts`
- Test: `server/runtime/compile-golden.test.ts` plus the existing suites

**Interfaces:**

- Produces `server/policy.ts` (runtime-neutral, moved verbatim): `COMPILER_VERSION`, `mcpToolKeys`, `mcpWriteToolKeys`, `effectiveBinding`, `activeAgentIds`, `validateReviewSetup`, `revokedSkillIds`, `pipelineNote(binding): string` (now exported), `ManualPipeline`, `PolicyBundle`, `PluginPolicy`, `PluginAgentRules`, `compilePluginPolicy`, `signPolicy`, `verifyPolicySignature`, `offlineOf`, `PolicyFileStatus`, `policyFileStatus`.
- Produces `server/runtime/opencode-compile.ts` (moved verbatim): `PermissionValue`, `PermissionBlock`, `compilePatternPolicy`, `compileAgentPermissions`, `CompiledConfig`, `compileConfig`, `findEffectiveAskRules`, `AGENT_ID_PATTERN`, `validateCompiledConfig`.

- [ ] **Step 1: Write the characterization test first** `compile-golden.test.ts`: build three bindings from `cloneBuiltInAgents()` and `DEFAULT_PIPELINE` (default; with `mcpAccess` for one server and one write tool; revoked with an org deny), and assert `sha256(canonicalJson(compileConfig(b)))` and `sha256(canonicalJson(compilePluginPolicy(b, 'http://127.0.0.1:9')))` equal constants. Obtain the constants by running the test once against the current `compile.ts`, paste them in, commit this test alone.
- [ ] **Step 2: Run** `npx vitest run server/runtime/compile-golden.test.ts` — Expected: PASS against the unmoved code.
- [ ] **Step 3: Move the code** into the two modules by the lists above, delete `compile.ts`, update every importer (mechanical). `opencode-compile.ts` imports what it needs from `policy.ts`.
- [ ] **Step 4: Run** `npx tsc -b && npx vitest run` — Expected: typecheck clean, 786 + golden tests pass, golden hashes unchanged (the test file is untouched by the move).
- [ ] **Step 5: Commit** `git commit -m "Split compile.ts into runtime-neutral policy and OpenCode compilation"`.

### Task 2: Runtime layout, generic policy file and skill install

**Files:**

- Create: `server/runtime/layout.ts`, `server/runtime/policy-file.ts`, `server/runtime/policy-file.test.ts`
- Modify: `server/deploy.ts` (its `readPolicyFile`, `renewPolicy`, `revokeInRepo`, `installSkills`, `unmountRevokedSkills` delegate to the generic versions with the OpenCode layout)

**Interfaces:**

- Produces:

  ```ts
  export interface RuntimeLayout {
    dir: string            // '.opencode' | '.claude'
    policyFile: string     // relative to dir: 'control-tower.policy.json' | 'control-tower/policy.json'
    secretFile: string     // 'control-tower/secret.json'
    skillsDir: string      // 'skills'
    commandsDir: string    // 'command' | 'commands'
  }
  export const OPENCODE_LAYOUT: RuntimeLayout
  export const CLAUDE_CODE_LAYOUT: RuntimeLayout
  export const policyPathOf = (repositoryPath: string, layout: RuntimeLayout): string
  export async function readPolicyAt(path: string): Promise<PluginPolicy | null>
  export async function renewPolicyAt(path: string, binding: Binding, secret: string, orgDeny: { reason: string; at: string } | null, now?: Date, force?: boolean): Promise<RenewResult>
  export async function revokePolicyAt(path: string, binding: Binding, towerUrl: string, secret: string): Promise<void>
  export async function installSkillsAt(repositoryPath: string, layout: RuntimeLayout, skills: SkillRef[]): Promise<string[]>
  export async function unmountSkillsAt(repositoryPath: string, layout: RuntimeLayout, revoked: string[]): Promise<string[]>
  ```

  (`RenewResult` moves to `policy-file.ts` and is re-exported from `deploy.ts`.)

- [ ] **Step 1: Write the failing tests** in `policy-file.test.ts` (temp directories): `policyPathOf` for both layouts; `readPolicyAt` is null for a missing file and the parsed policy otherwise; `renewPolicyAt` returns `'missing'`, `'tampered'` for an unsigned edit, `'fresh'` right after signing and `'renewed'` with `force`; `revokePolicyAt` leaves a policy whose `revoked` is true and whose signature still verifies; `installSkillsAt` writes `<dir>/skills/<id>/SKILL.md` for each layout and `unmountSkillsAt` removes only Tower-installed ids.
- [ ] **Step 2: Run** `npx vitest run server/runtime/policy-file.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** by lifting the bodies out of `deploy.ts` (behaviour unchanged) and make the `deploy.ts` functions one-line delegations using `OPENCODE_LAYOUT`.
- [ ] **Step 4: Run** `npx tsc -b && npx vitest run` — Expected: all pass; the existing deploy tests and the Task 1 golden hashes unchanged.
- [ ] **Step 5: Commit** `git commit -m "Parametrize policy file and skill install by runtime layout"`.

### Task 3: Tool inventory spike (live, throwaway)

Why: on 2.1.310 the `system/init` tool list in the spike did not show `Glob`, `Grep`, `WebFetch` or `TodoWrite` (many tools may be deferred), and the delegation tool is `Task` in init but `Agent` in hooks. The compiler's tool table must not be guessed.

**Files:**

- Modify: `scripts/spikes/claude-code-spike.mjs` (add scenario `tool-inventory`), `docs/adapters-scoping.md` (record the result in a new subsection of 11)

- [ ] **Step 1: Add the scenario:** a subagent defined with `tools: ["Read","Glob","Grep","Edit","Write","Bash","WebFetch","WebSearch","TodoWrite","Agent","Skill"]` and a prompt asking it to name, from its own tool list, every tool it holds (reply as a JSON array only). Report the names it lists, the names that were requested but absent, and the `tools` array of the main session's `system/init`.
- [ ] **Step 2: Ask the person to run** `node scripts/spikes/claude-code-spike.mjs <out>` in a terminal logged in to Claude Code (the tool-run permission may be denied in this session; then they run it and say "done").
- [ ] **Step 3: Record** the accepted tool names in `docs/adapters-scoping.md` section 11 and make them the `KNOWN_TOOLS` constant used in Task 4. If the run is not possible, Task 4 uses the conservative names `Read, Edit, Write, Bash, WebFetch, WebSearch, Skill, Agent` and Task 6 only warns on unknown names; ledger it as a ruling.
- [ ] **Step 4: Commit** `git commit -m "Spike the Claude Code tool inventory; record the accepted names"`.

### Task 4: The Claude Code compiler (pure)

**Files:**

- Create: `server/runtime/claude-code/compile.ts`, `server/runtime/claude-code/compile.test.ts`

**Interfaces:**

- Consumes: `effectiveBinding`, `activeAgentIds`, `revokedSkillIds`, `pipelineNote`, `mcpWriteToolKeys` (policy.ts); `HARD_DENY_READ`, `HARD_DENY_EDIT`, `HARD_DENY_BASH`, `ORCHESTRATOR_ID`, `REVIEWER_ID` (catalog.ts).
- Produces:

  ```ts
  export const MIN_CLAUDE_CODE_VERSION = '2.1.310'
  export const KNOWN_TOOLS: ReadonlySet<string> // from Task 3
  export interface ClaudeAgent {
    id: string
    description: string
    prompt: string
    tools: string[]
    disallowedTools: string[]
    model?: string
    permissionMode: 'dontAsk'
    skills: string[]
    maxTurns?: number
  }
  export interface ClaudeSettings {
    permissions: { defaultMode: 'dontAsk'; allow: string[]; deny: string[] }
    hooks: Record<
      string,
      Array<{
        matcher?: string
        hooks: Array<{ type: 'command'; command: string; timeout?: number; onFailure: 'block' }>
      }>
    >
    disableAllHooks: false
  }
  export interface ClaudeCommand {
    name: 'approve' | 'reject' | 'scope'
    description: string
    body: string
  }
  export interface ClaudeCodeConfig {
    agents: Record<string, ClaudeAgent>
    settings: ClaudeSettings
    commands: ClaudeCommand[]
    defaultAgent: string
  }
  export function compileClaudeCode(binding: Binding): ClaudeCodeConfig
  export function toolsFor(agent: AgentConfig): string[] // authority -> tool names
  export function bashPatternToRule(pattern: string): string // 'npm test*' -> 'Bash(npm test:*)'
  export function pathRule(tool: 'Read' | 'Edit', pattern: string): string // 'src/**' -> 'Edit(/src/**)'
  export function mcpToolName(server: string, tool: string): string // 'mcp__server__tool'
  export function renderAgentFile(agent: ClaudeAgent): string // frontmatter + prompt
  ```

- [ ] **Step 1: Write the failing tests:**
  - `toolsFor`: Research (read only, delegation to `web-reader`) gets `Read` and the search tools, no `Edit`, `Write`, `Bash`; Implementer gets `Edit`, `Write`, no `Bash`; Executer gets `Bash` and no `Edit`; web-reader gets only `WebFetch`; Reviewer is read-only; an agent with `read` default deny and no allow gets no read or search tools.
  - `bashPatternToRule('npm test*')` is `Bash(npm test:*)`, `bashPatternToRule('rm -rf *')` is `Bash(rm -rf:*)`, an exact command stays exact; `pathRule('Edit', 'src/**')` is `Edit(/src/**)`; `**/.env` becomes `Read(**/.env)`.
  - `mcpToolName('docs', 'search')` is `mcp__docs__search`.
  - `compileClaudeCode(default binding)`: `settings.permissions.defaultMode` is `dontAsk`; `deny` contains rules for every `HARD_DENY_READ` and `HARD_DENY_EDIT` pattern, for `.claude/**`, `CLAUDE.md` and `.claude/control-tower/secret.json`; no entry anywhere is `ask`; every hook entry has `onFailure: 'block'` and the matcher for tool events covers both `Agent` and `Task`; `bypassPermissions` appears nowhere.
  - **Review Focus 4** only the orchestrator's `tools` contains `Agent(research, planner, ...)`; a stage agent allowed to delegate (Research to the web reader) gets plain `Agent` and `agents.research.disallowedTools` is empty; no other agent has `Agent`.
  - `model`: `agent.model ?? binding.defaultModel` passes through; an agent with neither has no `model` key.
  - `renderAgentFile` yields YAML frontmatter with `name`, `description`, `tools` as a comma string, `model`, `permissionMode`, followed by the prompt (including `pipelineNote` for the orchestrator).
  - `commands` has `approve`, `reject`, `scope`, each with `disable-model-invocation: true` in its rendered frontmatter.
  - Revoked skills are removed from every agent's `skills`.
- [ ] **Step 2: Run** `npx vitest run server/runtime/claude-code/compile.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the functions above. Map `authority` to tools with the Task 3 table; scoped patterns never go into `disallowedTools`.
- [ ] **Step 4: Run** the new tests and `npx tsc -b` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Add the pure Claude Code compiler"`.

### Task 5: Safe settings merge and the managed manifest

**Files:**

- Create: `server/runtime/claude-code/merge.ts`, `server/runtime/claude-code/merge.test.ts`

**Interfaces:**

- Produces:

  ```ts
  export interface ManagedManifest {
    schema: 1
    settings: { allow: string[]; deny: string[]; hookCommands: string[] }
    files: string[] // relative to the repository: agent files, commands, skills the Tower wrote
  }
  export function mergeSettings(
    existing: unknown,
    managed: ClaudeSettings,
    previous: ManagedManifest | null,
  ): { settings: Record<string, unknown>; manifest: ManagedManifest['settings'] }
  export function planAgentFiles(
    repositoryPath: string,
    agents: ClaudeAgent[],
    previous: ManagedManifest | null,
  ): Promise<{ write: string[]; refuse: string[] }>
  export class InvalidSettingsError extends Error {}
  ```

- [ ] **Step 1: Write the failing tests:**
  - **Review Focus 1** `mergeSettings` keeps every unknown key and every user `allow`/`deny`/hook entry; adds the managed ones; a second merge with the manifest from the first is a no-op (**Review Focus 2**); a changed managed deny list removes the entries the previous manifest listed and adds the new ones, never a user entry; `existing` of `null` or `{}` works; an array or string as `existing` throws `InvalidSettingsError`.
  - `disableAllHooks: true` in the user's file is overwritten to `false` and reported (return value includes `warnings: ['disableAllHooks was true; set to false']`) because it would switch the Tower's hooks off.
  - `planAgentFiles`: an id whose `.claude/agents/<id>.md` does not exist is in `write`; one that exists and is listed in the previous manifest is in `write`; one that exists and is not is in `refuse`.
- [ ] **Step 2: Run** `npx vitest run server/runtime/claude-code/merge.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Hook entries are identified by `command` strings the manifest records, never by position.
- [ ] **Step 4: Run** the tests and `npx tsc -b` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Add the safe settings merge and managed manifest"`.

### Task 6: Static verification and version check

**Files:**

- Create: `server/runtime/claude-code/verify.ts`, `server/runtime/claude-code/verify.test.ts`
- Modify: `src/types.ts` (`VerificationReport.mode?: 'readback' | 'static'`, absent means readback)

**Interfaces:**

- Produces:

  ```ts
  export function compareVersions(a: string, b: string): number
  export async function claudeCodeVersion(cwd: string): Promise<string | null> // parses `claude --version`
  export function verifyClaudeCode(
    binding: Binding,
    config: ClaudeCodeConfig,
    installed: string | null,
    enforcer: { installed: boolean },
  ): VerificationReport // mode 'static'
  ```

- [ ] **Step 1: Write the failing tests** (pure, no process): `compareVersions('2.1.310', '2.1.114') > 0`, equal is 0; `verifyClaudeCode` reports problems for: installed version null ("Claude Code was not found on PATH"), below `MIN_CLAUDE_CODE_VERSION`; **Review Focus 3** an agent whose model is `openai/gpt-5.6` ("Claude Code runs Claude models only") and a reviewer sharing a model with a reviewed stage (reuses `validateReviewSetup`); an agent with an empty `tools` list ("would be spawned with zero tools"); an unknown tool name (a warning when `KNOWN_TOOLS` came from the conservative fallback, a problem otherwise); an agent id that is not `[a-z][a-z0-9-]{1,63}`; any hook without `onFailure: 'block'`; and `enforcer.installed === false` ("The enforcement hook is not installed yet; this binding cannot run"). With a fully valid config and `enforcer.installed: true` the report is `ok: true`; `mode` is `'static'` and each agent report lists `tools` as `{ [name]: true }` and `rules: []`.
- [ ] **Step 2: Run** `npx vitest run server/runtime/claude-code/verify.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** `claudeCodeVersion` runs `claude --version` with a 15 s timeout and returns the first `\d+\.\d+\.\d+` found.
- [ ] **Step 4: Run** the tests and `npx tsc -b` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Add static verification for Claude Code bindings"`.

### Task 7: `ClaudeCodeMaterializer`, adapter and registry

**Files:**

- Create: `server/runtime/claude-code/materializer.ts`, `server/runtime/claude-code/adapter.ts`, `server/runtime/claude-code/materializer.test.ts`
- Modify: `src/types.ts` (`RUNTIME_IDS = ['opencode', 'claude-code']`), `server/index.ts` (register the adapter; refuse to change `runtime` on a published binding), `server/schemas.ts` (already accepts `RUNTIME_IDS`)

**Interfaces:**

- Consumes: Tasks 2, 4, 5, 6; `RuntimeMaterializer` and `RuntimeAdapter` from `server/runtime/types.ts`.
- Produces: `export class ClaudeCodeMaterializer implements RuntimeMaterializer` and `export function createClaudeCodeAdapter(): RuntimeAdapter` whose `driver` rejects every call with `Claude Code driver arrives in phase 3`, whose `introspection.models()` returns the alias list `[{ id: 'sonnet' }, { id: 'opus' }, { id: 'haiku' }, { id: 'fable' }]` with `provider: 'anthropic'`, and whose `introspection.mcpServers()` returns `[]`.

- [ ] **Step 1: Write the failing tests** (temp git repository, no `claude` binary: inject the installed version):
  - `deploy` writes `.claude/agents/<id>.md` for each active agent, `.claude/settings.json`, `.claude/commands/{approve,reject,scope}.md`, `.claude/control-tower/policy.json` (signed; `verifyPolicySignature` true), `.claude/control-tower/secret.json` (mode 0600, **Review Focus 5**), `.claude/control-tower/.gitignore` (contains `secret.json`), `.claude/control-tower/managed.json`; the returned `DeploymentResult.files` lists them and `verification.mode` is `'static'`.
  - Because the enforcer is not installed in this phase, `verification.ok` is false and `problems` contains the enforcer message.
  - **Review Focus 1** a pre-existing `.claude/settings.json` with `{"model":"x","permissions":{"allow":["Bash(ls)"]}}` still has `model` and `Bash(ls)` after deploy; a pre-existing `.claude/agents/research.md` the Tower did not write makes deploy throw `/not written by the Control Tower/` before anything is written; an invalid `settings.json` throws `InvalidSettingsError` and leaves the file byte-identical.
  - **Review Focus 2** a second deploy produces identical agent, command and settings files (compare bytes) and an unchanged manifest.
  - `revoke` leaves a signed policy with `revoked: true`; `readPolicy` and `renewPolicy` behave as for OpenCode through the Task 2 helpers.
  - Skills: a Tower skill is installed under `.claude/skills/<id>/SKILL.md`; revoking it unmounts only that folder.
  - Registry: `createRuntimes([createOpenCodeAdapter(pool), createClaudeCodeAdapter()]).forBinding({ runtime: 'claude-code' }).id` is `'claude-code'`; the stub driver rejects `/phase 3/`.
- [ ] **Step 2: Run** `npx vitest run server/runtime/claude-code/materializer.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the materializer (writes in this order: policy and secret, agents, commands, skills, settings last so a failed merge leaves no half-installed hook config), the stub adapter, and the `index.ts` wiring: the publish route throws a clear 409 if `runtime` differs from the stored one on a published binding.
- [ ] **Step 4: Run** `npx tsc -b && npx vitest run` — Expected: all pass, golden hashes unchanged.
- [ ] **Step 5: Commit** `git commit -m "Add the Claude Code materializer and adapter (not runnable until phase 4)"`.

### Task 8: Seam guard, docs, verification

**Files:**

- Modify: `server/runtime/seam.test.ts` (neutral modules also may not import `runtime/claude-code/`), `docs/adapters-scoping.md` (phase 2 done note), `docs/status.md`, `README.md` (one paragraph: Claude Code bindings, what is and is not enforced yet)

- [ ] **Step 1: Extend the seam test:** add `policy.ts` and `runtime/policy-file.ts` to the neutral list and ban `runtime/claude-code/` imports there; assert `index.ts` is the only non-test module importing both adapters.
- [ ] **Step 2: Run** it — Expected: PASS (if it fails it names the leaking file).
- [ ] **Step 3: Docs** as listed; state plainly that Claude Code bindings are statically verified only and unrunnable until phases 3 and 4.
- [ ] **Step 4: Verify** `npx tsc -b && npx vitest run && npx vite build && npx prettier --check server src docs README.md` — Expected: clean; 786 plus new tests pass (ignore the untracked `docs/index.html`).
- [ ] **Step 5: Commit** `git commit -m "Guard the Claude Code seam and document phase 2"`.

---

## Self-review notes

- Spec coverage: section 6 phase 2 ("Claude Code materializer: agents JSON or files, settings with permissions and hooks, skills, commands, static verify") is Tasks 4 to 7; the `compile.ts` split the user asked for is Task 1; "fail the publish check on an untested version" is Task 6; the "pin versions" and "hard-deny `.claude/**`" consequences of 11.1 are Tasks 4 and 6.
- Decisions I made that you may want to change: plain agent names with refusal on collision (not a `ct-` prefix, which would force rewriting every prompt that names an agent); Claude Code bindings are unpublishable as runnable until the hook exists (honest gating over a half-working deploy); `.claude/**` is denied only in the Claude Code compile, so the OpenCode output stays byte-identical (a cross-runtime hard-deny list is a later, deliberate change with a compiler version bump).
- Unknown until Task 3 runs: the exact tool names Claude Code 2.1.310 accepts in `tools`; the plan degrades to warnings, not guesses.
- Largest risks: Task 1 (many importers, mitigated by the golden hashes) and Task 5 (merging into files people edit by hand).
- Not in this phase: the driver (phase 3), the hook and `/approve` semantics (phase 4), UI wording (phase 5).
