# Runtime adapters: scoping (Claude Code first, Codex second)

Status: analysis; phase 1 (the interfaces, with OpenCode as adapter number one) is implemented, see
`docs/superpowers/plans/2026-10-26-runtime-adapter-interfaces.md` and the note at the end of this file.
Prepared 26 October 2026.
Method: read of this codebase, plus the vendors' own documentation (Claude Code and Agent SDK pages on
code.claude.com; Codex pages on learn.chatgpt.com/developers.openai.com), fetched 26 October 2026 by research
helpers. Each helper listed what it did not read; those gaps are repeated in section 8 and are the reason
for the spikes in section 7. Nothing here was run against a real Claude Code or Codex installation.

## 1. Why, and what "adapter" must mean

The Tower's value is not OpenCode; it is a set of guarantees that happen to be implemented on OpenCode today:
per-stage authority, a gate between stages, an independent reviewer, readback verification, a correlated
trace, measured usage, and a tamper-evident record. An adapter is a way to keep those guarantees on another
agent runtime, and to say plainly which ones survive.

Goals

1. A binding names a runtime; the same pipeline, review loop, scope selection, ledger and audit work on it.
2. Each runtime shows a **guarantees table**: what is enforced, what is only observed, what is not available.
3. OpenCode behaviour does not change (the 739-test suite is the safety net).

Non-goals (first release): running mixed runtimes inside one run; hosted/multi-tenant; a universal
permission language that pretends all runtimes enforce equally.

Anti-goal: an adapter that silently weakens a guarantee. A runtime that cannot enforce something must say so
in the UI, in the publish check and in the evidence.

## 2. How coupled the code is today (measured)

26 non-test files mention OpenCode, but the real seams are few:

| Seam                 | Where                                                                                        | Size                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Driver (run a stage) | `orchestrator.ts` (8 calls), `stage-review.ts` (5), `index.ts` (3) via `opencode-server.ts`  | `createSession`, `prompt`, `messages`, `diff`, `abort`, `children`, pool |
| Materialize policy   | `compile.ts` (`compileConfig` → `opencode.json`), `deploy.ts` (writes `.opencode/**`)        | large; OpenCode permission keys and agent schema                         |
| Verify (readback)    | `deploy.ts` `verifyAgent` runs `opencode debug agent`; `mcp.ts` runs `opencode debug config` | small, but the only proof of what resolved                               |
| Enforce in-session   | `assets/plugins/control-tower.js` (OpenCode plugin API), `assets/control-tower/core.js`      | `core.js` is pure and reusable; the plugin shell is not                  |
| Discover             | `discovery.ts` (skills dirs, already reads `.claude/skills`), `mcp.ts`, models/providers     | small                                                                    |
| Probe (dry run)      | `probe.ts` (`OPENCODE_KEY` tool map, `layer: 'opencode'`)                                    | small                                                                    |
| UI wording           | `readiness.ts`, `EffectivePermissions.tsx`, `BindingPage.tsx`, `Dashboard.tsx`               | text and one field                                                       |

Good news: the driver side is narrow. Everything the Tower reads back from a stage is already normalised
into runtime-neutral records (`StageRun`: output, commands with exit codes, denials, changed files,
`Usage`). Review, scope, rounds, ledger, metrics, evidence and export never touch OpenCode.

Hard parts: (a) the in-session enforcement shell and its tool vocabulary (`core.js` expects OpenCode tool
names and argument shapes: `edit`/`write`/`apply_patch`, `filePath`, `patchText`, `task`); (b) the manual
Orchestrator, which relies on OpenCode's `task` delegation being interceptable; (c) readback verification.

## 3. The contract an adapter must meet

Four interfaces, each small. The first is the driver; the rest are build-time or in-repo.

1. **Driver** (Tower-driven runs). `startSession(stageSpec)`, `prompt(session, text, model?)`,
   `transcript(session)` normalised to `{text, commands[{command, exit, output}], deniedCalls[], usage, children}`,
   `diff(session)` as changed files and patches, `abort(session)`, `dispose()`.
2. **Materializer.** `compile(binding) → files + launch flags`, `deploy`, `remove`, and `verify` returning the
   same `VerificationReport` (resolved tools and rules per agent, problems).
3. **Enforcer** (in the repository). A thin shim per runtime that maps the runtime's tool-call event to the
   neutral `{role, tool, target}` the shared decision core already understands, and maps the answer back.
   Also: the signed expiring policy file, the outbox to the Tower, untrusted-content sanitising.
4. **Introspection.** `models()`, `skills()`, `mcpServers()`, `effectiveView(agent)` for the probe and the
   "what actually resolved" panel.

Everything else stays shared: classifier, review loop, context budget, usage, ledger, metrics, audit, export.

## 4. What each runtime offers (from the documentation)

| Need                           | OpenCode (today)                       | Claude Code                                                                                                                                                                                             | Codex CLI                                                                                                                                            |
| ------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Programmatic driver            | `opencode serve` HTTP                  | Agent SDK (`@anthropic-ai/claude-agent-sdk`, wraps the binary) or `claude -p --output-format stream-json`                                                                                               | `codex app-server` (JSON-RPC: threads, `turn/start`, `turn/interrupt`, `turn/diff/updated`) or `codex exec --json`                                   |
| Per-role agents                | agent block: tools, permissions, model | `.claude/agents/*.md` or `--agents`: `tools`, `disallowedTools`, `model`, `permissionMode`, `maxTurns`, `hooks`                                                                                         | TOML agents: instructions, model; **cannot** override sandbox, approval policy or MCP (inherited from the parent)                                    |
| Per-role authority             | per-agent permission map               | per-agent tool allow/deny and path rules (`Edit(...)`, `Read(...)`); Bash patterns are glob and bypassable                                                                                              | per **session**: `--sandbox`, permission profiles, `.rules` prefix rules, `writable_roots`; not per subagent                                         |
| Deny a tool call in session    | plugin hook throws                     | `PreToolUse` hook: exit 2 or `permissionDecision: "deny"`; hook input carries `agent_id` and `agent_type`                                                                                               | `PreToolUse` hook can deny or rewrite; input has no documented subagent identity; docs call hooks "a guardrail, not a complete enforcement boundary" |
| Hook failure behaviour         | plugin fails closed (signed policy)    | fails open by default; `onFailure: "block"` makes it fail closed                                                                                                                                        | errors and timeouts fail open for some hook kinds; hosted tools such as WebSearch bypass hooks                                                       |
| Tamper resistance              | repo-local files (documented limit)    | project `.claude/settings.json` hooks can be overridden by local settings, `--settings`, `disableAllHooks`; **managed settings** (`/Library/Application Support/ClaudeCode`, `/etc/claude-code`) cannot | project `.codex/` needs trust; **requirements.toml** (`/etc/codex`, MDM) cannot be overridden                                                        |
| Delegation gate (orchestrator) | `task` tool intercepted by plugin      | `PreToolUse` matching the `Agent` tool; main-thread agent via `--agent`; `Agent(type)` allowlist works there                                                                                            | delegation only on explicit instruction; `spawn_agent` tools; no equivalent gate documented                                                          |
| Different model for reviewer   | per-agent model                        | subagent `model`; `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` can override                                                                                                                                       | per-agent `model`, or a separate `exec` with `-c model=...` (flag unconfirmed)                                                                       |
| Usage                          | per-message `tokens`, `cost`           | result JSON `usage` (main loop only) and `modelUsage` (includes subagents), `total_cost_usd`; dedupe by `message.id`; client-side estimate                                                              | `turn.completed.usage` (input, cached, output, reasoning); app-server `thread/tokenUsage/updated`                                                    |
| Commands and exit codes        | `metadata.exit` in transcript          | `PostToolUse.tool_response`, `tool_result` events; **exit code field not confirmed**                                                                                                                    | app-server `commandExecution.exitCode`; `exec --json` `command_execution` item (exit field not confirmed)                                            |
| Changed files                  | session diff API                       | no documented list; use `git diff` on a worktree, or `PostToolUse` file paths                                                                                                                           | app-server `fileChange` and `turn/diff/updated`                                                                                                      |
| Abort                          | HTTP abort                             | SDK `interrupt()` / abort controller; CLI SIGINT then SIGTERM (143, no result)                                                                                                                          | app-server `turn/interrupt`; `exec`: kill the process                                                                                                |
| Readback of what resolved      | `opencode debug agent`                 | `system/init` lists tools, MCP servers, plugins; `/permissions` and `claude doctor` interactive; **no merged-config dump confirmed**                                                                    | `/debug-config`; app-server `config/read` and `configRequirements/read`                                                                              |
| Untrusted web content          | plugin rewrites `webfetch` output      | `PostToolUse` can replace output (`updatedToolOutput`); `WebFetch(domain:...)` rules                                                                                                                    | hooks do not cover hosted WebSearch; MCP readers possible                                                                                            |
| Telemetry                      | plugin events to the Tower             | OpenTelemetry metrics and events with `agent.name`, `query_source`, `TRACEPARENT` propagation; hooks to the Tower                                                                                       | OTel `codex.sse_event`; hooks                                                                                                                        |
| Skills and commands            | `.opencode/skills`, `command/`         | `.claude/skills`, `.claude/commands` (merged into skills)                                                                                                                                               | `.agents`, custom prompts                                                                                                                            |

Two consequences stand out:

- **Claude Code can carry nearly every guarantee**, because hooks fire inside subagents and identify them,
  subagent definitions restrict tools and model, and the SDK exposes hooks, `canUseTool`, per-message usage
  and interrupts. The honest gap is tamper resistance: per-repository hooks are overridable by the person at
  the keyboard unless the policy is delivered as managed settings, which need administrator rights.
- **Codex can carry the Tower-driven path but not the manual Orchestrator path**: sandbox and approvals are
  per session, subagents cannot hold different authority, and there is no documented delegation gate.
  Per-stage sessions (one `app-server` thread per stage, sandbox set per `turn/start`) fit the Tower's model
  well; per-agent authority inside one session does not.

## 5. Guarantees by runtime (proposed labels)

| Guarantee                                   | OpenCode | Claude Code                                                     | Codex                                  |
| ------------------------------------------- | -------- | --------------------------------------------------------------- | -------------------------------------- |
| Per-stage authority, Tower-driven runs      | Enforced | Enforced (flags + hooks)                                        | Enforced (per-session sandbox, rules)  |
| Per-stage authority, manual session         | Enforced | Enforced via hooks; tamper-resistant only with managed settings | Not available                          |
| Stage order and review gate, manual session | Enforced | Enforced via `Agent` hook                                       | Not available                          |
| Independent reviewer on another model       | Enforced | Enforced                                                        | Enforced for Tower-driven runs         |
| Readback verification after publish         | Full     | Partial (init event, static check)                              | Full via `config/read`                 |
| Untrusted web content quarantine            | Enforced | Enforced via hooks                                              | Partial (hosted search bypasses hooks) |
| Correlated trace                            | Full     | Full via hooks + OTel                                           | Partial (hooks lack agent identity)    |
| Usage and cost                              | Reported | Reported (whole tree via `modelUsage`)                          | Reported per turn                      |
| Signed expiring policy, fail closed         | Yes      | Yes with `onFailure: "block"`                                   | Not guaranteed (fail-open cases)       |

This table, per runtime, is part of the deliverable: the UI shows it on the binding page and the publish
check refuses combinations the runtime cannot honour (for example the manual Orchestrator on Codex).

## 6. Recommended order and shape

**Claude Code first.** It has the richest hook surface (including agent identity), the closest agent model
(tools, model, permission mode per role), the best programmatic result data, and it is the runtime most
likely to be what people at a meetup already use. Codex second, Tower-driven only.

Phases (rough, one developer; each ends with the full suite green):

| Phase | Work                                                                                                                                                                        | Effort        | Exit criteria                                                                     |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------- |
| 0     | Spikes (section 7)                                                                                                                                                          | 3 days        | Every "unconfirmed" in section 8 answered or accepted as a limit                  |
| 1     | Extract `RuntimeDriver`, `Materializer`, `Introspection` interfaces; OpenCode becomes adapter #1; `binding.runtime` (default `opencode`); neutral tool vocabulary in `core` | 4 to 5 days   | No behaviour change; all 739 tests pass; fake runtime in tests uses the interface |
| 2     | Claude Code materializer: `--agents` JSON or `.claude/agents`, `--settings` with permissions and hooks, skills, commands; static verify                                     | 4 to 5 days   | Publish check passes against a real repo                                          |
| 3     | Claude Code driver (Agent SDK or `claude -p`), transcript normaliser, usage from `modelUsage`, diff via git, abort                                                          | 5 days        | A real Research → Plan run with measured tokens                                   |
| 4     | Claude Code enforcer: hook shim over the shared core; `Agent` delegation gate; outbox to the Tower; `/scope`, `/approve` as commands                                        | 5 days        | Manual-session tests: order, review, scope, quarantine                            |
| 5     | UI: runtime on the binding, guarantees table, wording, readiness; docs; live verify scenario                                                                                | 3 days        | `pnpm verify:*` repeated per runtime                                              |
| 6     | Codex via app-server (Tower-driven only), reduced guarantees table                                                                                                          | about 2 weeks | A real run with per-stage sandbox and measured tokens                             |

Total for Claude Code about 4 to 5 weeks, Codex another 2 to 3. The estimates are judgement, not measurement.

## 7. Spikes to run before committing (about 3 days)

Claude Code

1. Does `PostToolUse` for Bash expose an exit code, and does `stream-json` `tool_result` carry it? (Exit
   codes decide pass or fail in Execute; if absent, wrap commands or read from the transcript.)
2. Is there a `--session-id` flag in the CLI, and what is the exact `--output-format json` shape?
3. Do project hooks run under `-p --bare` and with `--settings` from the Tower? What wins when both exist?
4. SDK or CLI subprocess for the driver? The SDK requires API-key authentication (third-party claude.ai
   login is not permitted), which affects who can use Tower-driven runs. Manual sessions are unaffected.
5. Hook latency per tool call (one process per call) and whether `http` hooks to the Tower are acceptable
   given fail-open defaults.
6. Can a worktree-based diff replace the per-session diff, and what is the baseline for a resumed session?

Codex 7. Does the `PreToolUse` input identify a subagent? Exit-code semantics for hook timeouts on local command hooks. 8. Confirm `codex exec` flags (`--model`, `--cd`) and the rollout path and schema; prefer app-server if unstable.

## 8. What the research did not confirm

Claude Code: the last ~83k characters of the hooks page (including the Stop hook's input), the managed-only
key list, whether any command dumps merged effective settings, the CLI `--session-id` flag, a sample of the
JSON result, and the `AgentDefinition` type. Codex: the sandbox/projects/requirements sections of the config
reference, `--model` and `--cd` on exec, the rollout path, and the `tokenUsage` payload. Every claim in
section 4 comes from the pages the helpers did read; treat the rest as open until the spikes.

## 9. Risks

- Hooks are code on the developer's machine. Without managed settings a per-repository policy on Claude Code
  or Codex is a guardrail, not a boundary. The Tower should say so, offer a managed-settings export for
  administrators, and keep the existing statement of limits in `docs/status.md` accurate per runtime.
- Bash command rules are bypassable (`/usr/bin/curl`, `sh -c`, `git -C . push`): the shim must inspect the full
  command text as the OpenCode plugin does today, not rely on glob rules.
- Vendor formats move (Claude Code transcripts are documented as unstable; Codex has retired settings
  between minor versions). Pin tested versions per adapter and fail the publish check on an untested version.
- Scope creep into a lowest-common-denominator permission model. Keep per-runtime compilers; share only the
  decision core and the normalised records.

## 10. Decisions needed

1. Claude Code first, Codex second (recommended), or the reverse?
2. Driver: Agent SDK (typed, in-process hooks, API key required) or `claude -p` subprocess (uses the
   user's own login, weaker control)? Recommended: SDK, with the subprocess as a later option.
3. Include the manual-session path for Claude Code in the first release (recommended: yes, it is the
   enforcement story), or Tower-driven runs only?
4. Is a managed-settings export (for administrators) in scope, or documented as a recommended hardening step?

## 11. Phase 0 findings (26 October 2026)

Three kinds of evidence, kept apart: **run** (executed here, observed), **types** (read from the published
`@anthropic-ai/claude-agent-sdk@0.3.310` type definitions), and **docs** (section 4). Nothing model-backed
could run: Claude Code here fails to authenticate (HTTP 401 inside the desktop app; "Not logged in" in the
terminal panel). The live script is ready (`scripts/spikes/claude-code-spike.mjs`); it now refuses to report
when a session cannot authenticate, because a first run reported "CONFIRMED" for hook denials that had simply
never executed. Run it once after `claude` /login to settle the "still open" rows below.

| #   | Question                                              | Result                                                                                                                                                                                                                                                                                                                            | Evidence                  |
| --- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Q1  | Exit code of a shell command in `PostToolUse`?        | **Not available.** `BashOutput` has `stdout`, `stderr`, `interrupted`, `returnCodeInterpretation?` and no numeric exit code. Execute cannot decide pass/fail from hooks alone (see 11.1)                                                                                                                                          | types                     |
| Q2a | `--session-id` exists?                                | Yes (`--session-id <uuid>`; also `sessionId` in the SDK, not combinable with `resume` unless `forkSession`)                                                                                                                                                                                                                       | run, types                |
| Q2b | JSON result shape                                     | `type, subtype, is_error, api_error_status, duration_ms, duration_api_ms, num_turns, result, stop_reason, total_cost_usd, usage, modelUsage, permission_denials, terminal_reason, session_id, uuid`, matches the docs. `usage` is the main loop only; `modelUsage` covers subagents and compaction                                | run (error result), types |
| Q3a | Do hooks identify the subagent?                       | Yes by type: `agent_id` (only inside a subagent) and `agent_type` on every hook input; `SubagentStart/Stop` require both. Live confirmation still open                                                                                                                                                                            | types                     |
| Q3b | Are project/user settings isolated?                   | CLI: `--setting-sources ""` loads no user, project or local settings (only ours ran, repository-local `disableAllHooks` ignored). SDK: `settingSources: []` ("isolation mode")                                                                                                                                                    | run, types                |
| Q3c | Can repository files disable Tower-supplied hooks?    | **Yes, in the CLI at 2.1.114**: a repository `.claude/settings.local.json` with `disableAllHooks: true` switched off hooks passed with `--settings`. Not with `--setting-sources ""`, or with an explicit `disableAllHooks: false` in the flag settings. `--bare` skips all hooks, including ours                                 | run                       |
| Q3d | Do the user's own plugin and hooks leak into a stage? | **Yes.** A default headless session ran three `SessionStart` hooks (the user's plugins); with `--setting-sources project` only ours ran. A driver must isolate                                                                                                                                                                    | run                       |
| Q5  | Cost of a hook per tool call                          | A Node hook process takes about 28 ms (median; p95 30 ms) per call. SDK hooks are in-process callbacks, with no process at all                                                                                                                                                                                                    | run, types                |
| Q6a | Changed files without a documented list               | Three sources: `gitDiff` and `structuredPatch` on the Edit and Write outputs; `enableFileCheckpointing` with `rewindFiles(userMessageId, {dryRun: true})` returning `filesChanged`; `git diff` on a worktree (the only one that sees Bash side effects). A setting, `bashEditDiffEnabled`, adds a changed-file list to Bash hooks | types                     |
| Q6b | Subagent usage                                        | `AgentOutput` carries `totalTokens`, `usage`, `totalToolUseCount`, `totalDurationMs`; `task_progress/notification` messages carry usage; final `modelUsage` is cumulative across main loop, subagents and compaction. Dedupe assistant messages by `message.id`                                                                   | types                     |
| Q7  | Driver: SDK or `claude -p`?                           | SDK, as decided. It bundles its own Claude Code binary (SDK 0.3.310 bundles 2.1.310), so the Tower pins the behaviour instead of depending on whatever `claude` is on the user's PATH, which here is 2.1.114 and older than the documentation (for example `onFailure`)                                                           | run, types                |

### 11.0 Live run (Claude Code 2.1.310, haiku, 26 October 2026)

The login worked and the script ran every scenario. Results (raw evidence kept outside the repository):

| Question                          | Result                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exit code of a failing command    | A non-zero exit does **not** fire `PostToolUse`; the stream shows the tool result as `"Exit code 3\nout"` with `is_error: true`. A zero exit fires `PostToolUse` (seen in the crash scenario). So the code exists only as text. The script did not register `PostToolUseFailure`, so whether `error` carries it is still to be confirmed (script fixed) |
| Deny by JSON `permissionDecision` | **Confirmed.** The call did not run; the model saw `PreToolUse:Bash hook error: <reason>`; the denial is listed in the result's `permission_denials` with `tool_use_id` and input, so a denial is evidence the Tower can read back                                                                                                                      |
| Deny by exit code 2               | **Confirmed**, same effect                                                                                                                                                                                                                                                                                                                              |
| A crashing hook (exit 1)          | **Fails open by default**: the command ran. The stream's `hook_response` carries `outcome: "error"`, `exit_code: 1` and `stderr`, so the Tower can detect it afterwards (with `--include-hook-events`)                                                                                                                                                  |
| `onFailure: "block"`              | **Confirmed on 2.1.310**: the call was refused with "failed; blocking because onFailure is \"block\"". It was not honoured-or-absent on 2.1.114, so it needs a minimum version                                                                                                                                                                          |
| Subagent identity                 | **Confirmed.** `PreToolUse`/`PostToolUse` inside the subagent carry `agent_id` and `agent_type` (`scout`); `SubagentStart` and `SubagentStop` fire (`SubagentStop` has `agent_transcript_path`, `last_assistant_message`); the main-thread call has neither                                                                                             |
| Delegation tool and its input     | The tool is named **`Agent`** in 2.1.310 (`Task` in 2.1.114); input keys `description, prompt, run_in_background, subagent_type`. A gate must match both names                                                                                                                                                                                          |
| Subagent `tools` allowlist        | No `Bash` call came from the subagent. Moderate evidence only: the model may simply not have tried; confirm with a prompt that forces the attempt                                                                                                                                                                                                       |
| Edit tool in hooks                | `PostToolUse` for `Edit` carries `tool_input.file_path` and `tool_response` with `filePath`, `structuredPatch`, `originalFile`; `git diff` in the worktree saw the change                                                                                                                                                                               |
| JSON result and usage             | Matches the types: `usage`, `modelUsage` keyed by model with tokens, cache tokens and `costUSD`, `total_cost_usd`, `permission_denials`, plus `subagent_stats` and `safety_stops`                                                                                                                                                                       |
| `--session-id`, `--resume`        | Both work (the resumed session remembered the word). Whether the resumed result's cost is cumulative is **not decidable** from this run (0.00102 then 0.00235); the design avoids it by never resuming a stage session                                                                                                                                  |

### 11.1 Consequences for the design

1. **Execute should not use the model's Bash at all.** With the exit code available only as text (`Exit code N`, in the tool result and possibly `PostToolUseFailure.error`), the Tower exposes
   an in-process MCP tool (the SDK's `createSdkMcpServer`) that runs only the allowlisted verification
   commands itself and returns the real exit code and output. The Executer agent gets that tool and no
   Bash. This keeps "pass or fail comes from exit codes, not prose" and removes the Bash-pattern bypass
   problem for that stage. Manual sessions, which run Bash directly, can read the code from the text only once
   `PostToolUseFailure` is confirmed (zero exit is `PostToolUse`); until then they show "unknown", which the
   inspector already supports.
2. **Use SDK callback hooks, not hook files, for Tower-driven runs.** They cost nothing per call, carry
   `agent_id` and `agent_type`, cannot be disabled by repository files, and run with `settingSources: []`
   so neither the user's plugins nor the repository's settings interfere. File-based hooks remain necessary
   only for manual sessions.
3. **Hard-deny `.claude/**` and `CLAUDE.md` edits** for governed agents, as `.opencode/**` is today, because
   a repository settings file can disable hooks (Q3c). Manual sessions should also record the effective
   settings sources at `SessionStart` and flag `disableAllHooks`.
4. **Changed files**: use `enableFileCheckpointing` for the stage's own edits and a per-run git worktree
   (or a recorded baseline commit) for the complete picture, including Bash side effects.
5. **Usage**: read `modelUsage` from the final result per stage session (it already includes subagents) and
   the per-message `message.id` dedupe; keep the "unknown, not zero" rule.
6. **Fail-closed hooks need a minimum version**: set `onFailure: "block"` on every enforcing hook (works on
   2.1.310, not on 2.1.114), match both `Task` and `Agent` for delegation, and read `hook_response.outcome`
   in the stream so a failed hook is recorded as a gap instead of passing silently.
7. **Pin by SDK version**: record the SDK and bundled Claude Code versions on the run snapshot and fail the
   publish check on an untested version.

Revised phase 1 to 5 effort is unchanged; the Execute tool adds about 2 days to phase 3, and the
`disableAllHooks` guard adds about a day to phase 4.

## 12. Phase 1 done (26 October 2026)

`server/runtime/` now holds `RuntimeDriver`, `RuntimeMaterializer`, `RuntimeIntrospection`, a registry
(`createRuntimes`, `staticRuntimes`, `runtimeOf`) and the OpenCode adapter, which wraps the existing code. A
binding may name its runtime (`runtime?`, default `opencode`). The orchestrator, the stage reviewer, the
usage, ledger and export code, and `index.ts` reach a runtime only through the registry; a seam test fails
if they import OpenCode's modules again. A shared driver contract suite (`server/runtime/contract.ts`) runs
against the OpenCode driver and a scripted fake, and a full pipeline test runs on the fake alone. Behaviour is
unchanged: the compiled output, `.opencode/**` files and the call order against OpenCode are as before.

Next: phase 2 (a Claude Code materializer: `--agents`, `--settings`, skills, commands, static verification),
which starts by splitting the OpenCode-specific compile out of `compile.ts`.

### 11.2 Tool inventory (pending a live run)

Scenario 7 of `scripts/spikes/claude-code-spike.mjs` asks a subagent defined with
`tools: [Read, Glob, Grep, Edit, Write, Bash, WebFetch, WebSearch, TodoWrite, Agent, Skill]` which of them it
really holds. It has not run: starting commands in the terminal panel was refused in this session, so the
person has to run it (`node scripts/spikes/claude-code-spike.mjs <out>`). Until then the compiler uses the
conservative names `Read, Edit, Write, Bash, WebFetch, WebSearch, Skill, Agent` and the verifier only
warns on a name it does not know. The first live run showed that `system/init` on 2.1.310 lists `Task` for
delegation while hooks report `Agent`, and did not list `Glob`, `Grep`, `WebFetch` or `TodoWrite`, so the
search tools may be deferred rather than absent.

## 13. Phase 2 done (26 October 2026)

`compile.ts` is split into `server/policy.ts` (runtime-neutral) and `server/runtime/opencode-compile.ts`; golden
hashes taken before the split prove the OpenCode output did not change. `server/runtime/claude-code/` compiles a
binding into subagent files, a settings fragment (a session-wide deny floor, hooks that fail closed, no prompts),
three commands a model cannot invoke, and the signed policy; merges settings without touching a person's own
entries (every Tower entry is listed in `.claude/control-tower/managed.json`); refuses to overwrite agent or
command files the Tower did not write; and verifies statically (installed version, Claude-only models, tools,
reviewer independence). A binding can be created for `claude-code`, but it is **not runnable**: verification
reports that the enforcement hook is not installed, and the driver arrives in phase 3. Until the hook
exists the settings fragment (whose hooks fail closed) is **staged** in `.claude/control-tower/settings.staged.json`
and `.claude/settings.json` is not touched, so no repository is left with hooks pointing at a missing file; phase 4
activates it. Agent and command files of agents that leave the pipeline are removed on the next deploy, and the
manifest is written before the other files so a failed deploy cannot lock the Tower out of its own files.

Known gaps carried forward: the tool inventory live run (11.2); agent prompts still say "task tool" where
Claude Code calls it `Agent`; `mcp.ts` still holds reader helpers that `policy.ts` imports; Claude Code's
`.claude/**` hard deny exists only in the Claude compile, not in the shared lists.
