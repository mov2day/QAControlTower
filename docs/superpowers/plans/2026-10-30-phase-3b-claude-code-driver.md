# Phase 3b: Claude Code driver (Tower-driven runs) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Tower runs pipeline stages on Claude Code through the Agent SDK, with the same guarantees it states for OpenCode or stronger: every tool call decided by the shared decision core before it runs (failing closed), Execute decided by real exit codes from the sandboxed executor (the Executer has no Bash), changed files from a per-session git baseline, usage from `modelUsage` ("unknown, not zero"), abort by interrupt, and the model that ran checked against the binding.

**Architecture:** New modules in `server/runtime/claude-code/`: `sdk.ts` (the pinned SDK surface the driver uses, injectable), `tools.ts` (Claude tool names to the neutral vocabulary), `models.ts` (full model ids, effective-model check), `options.ts` (pure: binding + stage to SDK `Options`), `hooks.ts` (SDK callback hooks over `decideToolCall`), `command-tool.ts` (the Tower's `run_command` MCP tool over `runAllowlistedCommand`), `baseline.ts` (git tree baseline per session), `driver.ts` (`ClaudeCodeDriver implements RuntimeDriver`). `adapter.ts` swaps its stub driver for the real one; `server/index.ts` passes the binding lookup (one line, unavoidable: the driver interface gives a repository path, not a binding). A scripted fake of the SDK lives in `server/testing/fake-claude-sdk.ts`.

**Tech Stack:** TypeScript (ESM, `.js` suffixes), vitest, zod, `@anthropic-ai/claude-agent-sdk@0.3.310` (exact; bundles Claude Code 2.1.310, the version in `TESTED_VERSIONS`).

**Spec:** [2026-10-30-runtime-adapters-final-plan.md](2026-10-30-runtime-adapters-final-plan.md) sections 2, 5 and 6 (3b); evidence in [adapters-scoping.md](../../adapters-scoping.md) §11, §11.1, §14.1 and §15.

## Global Constraints

- **OpenCode output is byte-identical**: golden hashes in `server/runtime/compile-golden.test.ts` do not move.
- **One compiler.** Agents, tools and permission rules come from `compileClaudeCode` (the same function that writes `.claude/**`), so manual files and Tower runs cannot drift. The driver only narrows (Executer loses Bash, gains `run_command`).
- **Isolation from the person's setup.** `settingSources: []`, `strictMcpConfig: true`, an environment from `childEnvironment` (model overrides never pass), and a Tower-owned `CLAUDE_CONFIG_DIR` per session, so neither user settings, plugins, a login token nor alias remaps reach a stage.
- **API key only.** Tower-driven runs need `ANTHROPIC_API_KEY` in the Tower's environment (decision 1). Without one, `prompt` refuses with that reason; the driver never falls back to a login.
- **Fail closed.** A hook that throws, an unknown tool name, a missing policy, an alias model or a missing executor refuses; nothing degrades to "allow" or to the model's shell.
- **Full model ids only** (`claude-…` with a version). Aliases (`sonnet`, `opus`, …) are refused before launch, and a main-thread model that differs from the bound one fails the stage.
- Touch only `server/runtime/claude-code/**`, `server/runtime/capabilities.ts` (claude-code rows), `server/testing/` (new fakes), `package.json`/`pnpm-lock.yaml`, docs; `server/index.ts` for the one wiring line. Commit per task on `claude/runtime-3b-claude-driver-abdb61`; no co-author or "generated with" lines.
- Unit tests make no network calls and need no key. `pnpm` is not on PATH: `./node_modules/.bin/{vitest,tsc,prettier}`.

## Review Focus

1. Every path through the PreToolUse hook that is not an explicit policy "allow" denies, including exceptions (Task 4).
2. The Executer session has no `Bash` anywhere (base tools, agent tools, allow rules), and `run_command` refuses before spawning (Task 5).
3. The child environment and options: no inherited model or base-URL variable, no user settings, no user config folder (Task 3).
4. Usage is "not reported" (zero messages), never zero spend, when the result carries no `modelUsage` (Task 7).
5. A model mismatch or provider error rejects `prompt`; it never returns an empty reply (Task 7).

---

### Task 1: Pin the SDK

**Files:** Modify `package.json`, `pnpm-lock.yaml`. Create `server/runtime/claude-code/sdk.ts`, `server/runtime/claude-code/sdk.test.ts`.

**Interfaces:** `ClaudeSdk { query: typeof query; createSdkMcpServer: typeof createSdkMcpServer }`, `realSdk: ClaudeSdk`, `SDK_VERSION = '0.3.310'`, `bundledClaudeCodeVersion(): string | null` (reads the SDK's `package.json` `claudeCodeVersion`).

- [ ] `npx pnpm@10.34.7 add --save-exact @anthropic-ai/claude-agent-sdk@0.3.310`.
- [ ] Tests: `package.json` pins exactly `SDK_VERSION`; the bundled Claude Code version is in `TESTED_VERSIONS['claude-code'].tested`.
- [ ] Commit "Pin the Claude Agent SDK".

### Task 2: Tool names and model ids

**Files:** Create `tools.ts`, `tools.test.ts`, `models.ts`, `models.test.ts` in `server/runtime/claude-code/`.

**Interfaces:**

- `toNeutral(toolName, input) → { kind: 'decide'; call: NeutralCall } | { kind: 'free' } | { kind: 'unknown' }`. `Read`, `Glob`, `Grep`, `LS` → `read` (file path, or the search path, or `.`); `Edit`, `Write`, `MultiEdit`, `NotebookEdit` → `edit`; `Bash` → `shell`; `WebFetch` → `fetch`; `WebSearch` → `search`; `Agent` and `Task` → `delegate` (`subagent_type`); `Skill` → `skill`; `mcp__tower__run_command` → `shell` on the joined argv; other `mcp__<server>__<tool>` → `mcp` with `mcpToolKey(server, tool)`; `TodoWrite` → free; anything else → unknown (refused).
- `deniedToolName(call)`: the Tower's canonical names (`read`, `edit`, `bash`, `webfetch`, `websearch`, `task`, `skill`, MCP key) for evidence.
- `isFullModelId(id)`, `CLAUDE_MODELS` (full ids offered by introspection), `effectiveModelProblem(bound, mainThreadModels) → string | null`.

- [ ] Tests: each mapping, both delegation names, unknown refused, tower tool joins argv; aliases rejected and full ids accepted; mismatch message names both models.
- [ ] Commit "Map Claude Code tools and models to the Tower's vocabulary".

### Task 3: Launch options

**Files:** Create `options.ts`, `options.test.ts`.

**Interfaces:** `stageOptions({ binding, agentId, model, root, baseEnv, configDir, hooks, commandServer }) → { options: Options; dropped: string[] } | { refused: string }`. Agents from `compileClaudeCode(binding)` with the bound model on the stage agent; `agent: agentId`; base `tools` = the union of the stage agent's and its delegates' Claude tools; `allowedTools` = compiled allow rules; `settings.permissions.deny` = compiled deny rules; `permissionMode: 'dontAsk'`; `settingSources: []`; `strictMcpConfig: true`; `env` = `childEnvironment(baseEnv, { allow: ['ANTHROPIC_API_KEY'], set: { CLAUDE_CONFIG_DIR: configDir, CLAUDE_AGENT_SDK_CLIENT_APP } })`. Execute stage (`agent.stage === 'execute'`): Bash removed everywhere, `mcp__tower__run_command` added, `mcpServers: { tower }`; no command server → refused with the executor reason.

- [ ] Tests: no `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_*_MODEL`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_SUBAGENT_MODEL` in `env` when the base has them (this machine's remap), `settingSources` empty, config dir is ours; alias refused; Executer has no Bash in tools, agent tools or allow rules; missing API key refused; agents match the compiler's output.
- [ ] Commit "Build Agent SDK options from the Claude Code compiler".

### Task 4: Hooks over the decision core

**Files:** Create `hooks.ts`, `hooks.test.ts`.

**Interfaces:** `decisionHooks({ policy, root, mainAgent, onDenied }) → Options['hooks']` with one `PreToolUse` matcher `*`. Agent = `agent_type` from the hook input, else the stage agent. Allowed → no decision (Claude Code's own deny rules and `dontAsk` still apply); refused → `permissionDecision: 'deny'` with the rule; unknown tool or any exception → deny (`HOOK-FAILED-CLOSED`). Every denial is reported with `tool_use_id`, canonical tool, target, rule and detail.

- [ ] Tests: allowed edit passes; `.env` edit denied with rule; subagent identity used; unknown tool denied; a throwing policy denies; `Task` and `Agent` both gated.
- [ ] Commit "Decide Claude Code tool calls with the shared decision core".

### Task 5: The Execute command tool

**Files:** Create `command-tool.ts`, `command-tool.test.ts`.

**Interfaces:** `stageSandbox(root, policy, tmp) → StageSandbox` (writable: the repository and a session temp folder; denied: the hard-deny read patterns and the agent's denied reads made absolute under the root; network off). `commandTool({ policy, agentId, root, executor, sandbox, env, onCommand, onDenied })` → SDK tool `run_command({ argv: string[] })` returning the exit code and output; refusals return an error result and are recorded as denials, never run. `commandServer(sdk, tool)`.

- [ ] Tests (spy executor): allowlisted command runs and records its exit code; `git push` refused without spawning and recorded; executor error recorded as exit `null`; sandbox has network off and `.env` denied.
- [ ] Commit "Run Execute commands through the sandboxed executor".

### Task 6: Changed files from a git baseline

**Files:** Create `baseline.ts`, `baseline.test.ts`.

**Interfaces:** `ChangeTracker { begin(root, key): Promise<void>; changes(root, key): Promise<ChangedFile[]> }`; `gitTracker()`: `begin` writes the working tree (tracked and untracked, ignoring `.gitignore`d files) to a tree object through a temporary index, without touching the person's index, refs or files; `changes` does it again and diffs the two trees (status and patch per file). Not a repository → no changes, never throws.

- [ ] Tests on a temporary repository: an edit, a new file and a deletion appear with status and patch; the real index and `git status` are unchanged; a folder that is not a repository yields `[]`.
- [ ] Commit "Record changed files against a per-session git baseline".

### Task 7: The driver and the scripted SDK

**Files:** Create `driver.ts`, `driver.test.ts`, `server/testing/fake-claude-sdk.ts`.

**Interfaces:** `ClaudeCodeDriver(options: { binding(root): Binding | null; policy?(root): Promise<PluginPolicy | null>; sdk?: ClaudeSdk; executors?(): Promise<SandboxedExecutor[]>; changes?: ChangeTracker; env?: NodeJS.ProcessEnv; tempRoot?: string })`. `createSession` makes a UUID and starts the baseline; `prompt` resolves binding, policy, model and executor, runs `query` with the session id (resume on a second prompt), keeps the `Query` for `abort` (`interrupt()`), reads the init message, main-thread assistant models and the result; an error result, assistant error or thrown query rejects with the provider's message; a model mismatch rejects. `collect`/`usage` read the session record: commands from `run_command`, denials from hooks and `permission_denials` (deduplicated by `tool_use_id`), changed files from the tracker, usage summed over `modelUsage` with `reportedMessages` = distinct assistant message ids (0 without `modelUsage`).

`FakeClaudeSdk`: implements `query` and `createSdkMcpServer` from a script (tool calls run through the real hooks and the real `run_command` handler, assistant text, model, `modelUsage`, error results), records the options it was given.

- [ ] `runDriverContract('ClaudeCodeDriver', …)` passes on the fake.
- [ ] Further tests: denied write recorded once with its rule; Execute without an executor rejects with the reason and never calls `query`; no API key rejects; model mismatch rejects; usage without `modelUsage` reports zero messages; abort interrupts a running query; options seen by the SDK carry no model overrides.
- [ ] Commit "Add the Claude Code driver for Tower-driven runs".

### Task 8: Adapter wiring and introspection

**Files:** Modify `adapter.ts`, `server/index.ts` (one line). Create `adapter.test.ts`.

- [ ] `createClaudeCodeAdapter({ binding })` uses `ClaudeCodeDriver`; `models()` returns full ids only; `launchContext` reports the SDK's bundled Claude Code version and binary for the `tower` path.
- [ ] Tests: models are all full ids; tower launch context version equals the bundled version.
- [ ] Commit "Wire the Claude Code driver into the adapter" (message says why `server/index.ts` changed).

### Task 9: Real-binary readback and the live run

**Files:** Create `server/runtime/claude-code/live.test.ts` (skipped unless `CT_LIVE_CLAUDE=1`).

- [ ] Readback without a model (no key needed beyond a placeholder, interrupted before the first request): with this machine's alias remaps in the base environment and user settings, the bundled binary's `system/init` reports the bound full model id, `apiKeySource` not from a login, the Executer's tools without `Bash` and with `mcp__tower__run_command`, and no user plugins or MCP servers.
- [ ] Live run (only with `ANTHROPIC_API_KEY`): Research → Plan → Implement → Execute on a throwaway repository; measured tokens; a denied write recorded as a denial; an Execute failure decided by exit code. Without a key: skipped and reported open.
- [ ] Commit "Add the opt-in Claude Code readback and live checks".

### Task 10: Levels, docs, verification

**Files:** Modify `server/runtime/capabilities.ts` (claude-code rows only), `docs/adapters-scoping.md` (§16), `docs/status.md` if it lists phases.

- [ ] Levels only from evidence: readback-backed rows may reach `configured`; nothing reaches `verified` without the live run.
- [ ] `./node_modules/.bin/tsc -b`, `./node_modules/.bin/vitest run`, `./node_modules/.bin/prettier --check` on changed files; golden hashes unchanged.
- [ ] Commit "Record phase 3b levels and evidence".

## Self-review notes

- Spec coverage: SDK pinned (T1); `settingSources: []`, allowlisted env, compiler reuse (T3); hooks wired to the decision core failing closed (T4); Execute via SDK MCP tool on the Tower executor, no Bash, no fallback (T3, T5); changed files from a git baseline (T6; checkpointing left optional, as the task allows); usage, abort, effective-model check, contract (T7); alias fix in introspection (T8); live acceptance (T9); levels (T10).
- Not in 3b: the binding's own MCP servers in Tower-driven Claude runs (not connected; MCP tools stay refused unless connected later), project skills and `CLAUDE.md` (not loaded with `settingSources: []`), checkpoint-based rewind, Linux executor.
