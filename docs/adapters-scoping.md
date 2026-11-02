# Runtime adapters: scoping (Claude Code first, Codex second)

Status: phases 1 and 2 are implemented (sections 12 and 13). Section 14 records the feasibility probes of
30 October 2026. **The current plan is
[docs/superpowers/plans/2026-10-30-runtime-adapters-final-plan.md](superpowers/plans/2026-10-30-runtime-adapters-final-plan.md)**,
which replaces the phase tables in sections 6 and 14.4 and sets the rules for what may be called enforced.
Prepared 26 October 2026; revised 30 October 2026.
Method: read of this codebase, plus the vendors' own documentation (Claude Code and Agent SDK pages on
code.claude.com; Codex pages on learn.chatgpt.com/developers.openai.com), fetched 26 October 2026 by research
helpers. Each helper listed what it did not read; those gaps are repeated in section 8 and are the reason
for the spikes in section 7. Sections 1 to 10 were written before anything ran against a real installation; the probes and live runs since are in sections 11 to 14, each marked with its kind of evidence.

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

Phases (rough, one developer; each ends with the full suite green). _Superseded on 30 October 2026 by
section 14.4; kept for the record._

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

## 14. Feasibility check: pushing Claude Code and Codex (30 October 2026)

Question: can both runtimes be taken to runnable, and in what order? Evidence kinds as in section 11:
**run** (executed here), **types** (Codex app-server protocol generated by the installed CLI with
`codex app-server generate-ts [--experimental]` and `generate-json-schema`), **docs** (section 4).
Installed: Claude Code 2.1.310 (spike ran on `claude-haiku-5-5`), Codex CLI 0.165.0 (latest 0.166.0,
logged in with ChatGPT), Agent SDK latest 0.3.314 (not yet a dependency). No Codex model session was run.

### 14.1 Claude Code: what changed since section 11

| Question                                 | Result                                                                                                                                                                                                                                                                                                                                                                          | Evidence |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Section 11.0 findings still hold         | **Yes.** Deny by JSON and by exit 2, fail-open crash, `onFailure: "block"`, subagent identity, `Agent` delegation name and keys, `--session-id`, `--resume`, Edit paths in `PostToolUse`, `git diff`, JSON result and `modelUsage` all re-confirmed                                                                                                                             | run      |
| Exit code of a failing command           | **Available as text only, but reliably:** a non-zero exit fires `PostToolUseFailure` with `error: "Exit code 3\nout"` (keys: `error`, `is_interrupt`, `duration_ms`, `tool_input`, `tool_use_id`, ...). Manual sessions can record the code by parsing `^Exit code (\d+)`; no match stays "unknown". Tower-driven Execute still uses the Tower's own command tool (11.1 item 1) | run      |
| Tool inventory of a subagent (11.2)      | **Still open.** The subagent was launched in the background ("Async agent launched"), so its reply never came back. The scenario must ask for `run_in_background: false`. Compiler keeps the conservative names                                                                                                                                                                 | run      |
| **New: the user's environment leaks in** | The spike first **failed**: this machine's user settings and inherited environment (`ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`, a user-settings `ANTHROPIC_BASE_URL` pointing at a local proxy) remapped `haiku` to a non-Claude model. With those variables removed for the child process it ran                           | run      |

Consequences (new):

1. **The driver launches with an allowlisted environment**, not the inherited one: drop every
   `ANTHROPIC_*` model or base-URL variable and `CLAUDE_CODE_SUBAGENT_MODEL`, pass only the credentials and
   paths the Tower chooses, and keep `settingSources: []`. Record the effective model from `modelUsage`
   keys on every stage and fail the stage if it is not the bound model.
2. **Reviewer independence can be silently defeated** in a manual session: `CLAUDE_CODE_SUBAGENT_MODEL`
   forces every subagent, Reviewer included, onto one model, and a user-settings `env` block can remap
   aliases to another vendor. Static verification warns when the publishing machine has either; the
   `SessionStart` hook records them and the Inspector marks the session "reviewer independence not
   guaranteed". Bindings should name full model ids, never aliases.
3. **Authentication is a product decision.** The Agent SDK expects an API key for third-party tools; this
   machine is signed in with a claude.ai login. Tower-driven Claude Code runs therefore need
   `ANTHROPIC_API_KEY` (or a cloud provider) configured for the Tower. Manual sessions use the person's own
   login and are unaffected.

### 14.2 Codex: what the app-server protocol offers (types, not behaviour)

Section 4 rated Codex "Tower-driven only, reduced guarantees" from documentation. The app-server protocol of
0.165.0 is richer:

| Need                      | What the protocol offers                                                                                                                                                                                                                                                                                                                                                                   | Evidence                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| Per-stage authority       | `turn/start` takes `sandboxPolicy` (`readOnly`, `workspaceWrite{writableRoots, networkAccess}`), `approvalPolicy`, `model` and `cwd` per turn; `thread/start` takes `config` overrides, `baseInstructions`, `developerInstructions`, `ephemeral`                                                                                                                                           | types                        |
| **Tower as the approver** | Server-to-client requests `item/commandExecution/requestApproval` (full `command` text, `cwd`, `threadId`, parsed `commandActions`) and `item/fileChange/requestApproval`, answered `accept`/`decline`/`cancel`. With `approvalPolicy: "on-request"` (or `granular`) the Tower decides each call that needs approval in process with the shared decision core, like the SDK's `canUseTool` | types                        |
| OS-level path rules       | Permission profiles with `FileSystemSandboxEntry {path or glob_pattern, access: read/write/deny}`: secrets can be denied by the OS sandbox, not only by a hook. Stronger than OpenCode or Claude Code                                                                                                                                                                                      | types                        |
| Exit codes                | `commandExecution` items carry a numeric `exitCode`, `aggregatedOutput`, `durationMs`. Pass/fail can come from real exit codes                                                                                                                                                                                                                                                             | types                        |
| Changed files             | `fileChange` items list `{path, kind, diff}`; `turn/diff/updated` streams the turn diff                                                                                                                                                                                                                                                                                                    | types                        |
| Usage                     | `thread/tokenUsage/updated` with `total` and `last`: input, cached input, cache write, output, reasoning tokens. No cost field: cost stays "unknown" unless priced by the Tower                                                                                                                                                                                                            | types                        |
| Subagent identity         | `collabAgentToolCall` items carry `senderThreadId` and `receiverThreadIds`, and approval requests carry `threadId`, so a delegated thread is attributable. For Tower-driven runs delegation is switched off instead (`features.multi_agent=false` per thread); the Tower orchestrates                                                                                                      | types                        |
| Tower-owned tools         | `dynamicTools` on `thread/start` and the `item/tool/call` request (experimental API): the same "Tower runs the allowlisted command" Execute tool as Claude Code                                                                                                                                                                                                                            | types (experimental)         |
| Readback                  | `config/read` returns the merged config with per-key `origins` and `layers`; `configRequirements/read` returns managed requirements (`allowedSandboxModes`, `allowedApprovalPolicies`, `allowManagedHooksOnly`)                                                                                                                                                                            | types                        |
| Hooks (manual sessions)   | `hooks` feature is stable; events include `preToolUse`, `permissionRequest`, `subagentStart`/`subagentStop`; repository hooks need persisted trust. Whether `preToolUse` input names the subagent is still unconfirmed                                                                                                                                                                     | types, run (`features list`) |
| Authentication            | Works with the person's ChatGPT login (no API key needed for Tower-driven runs)                                                                                                                                                                                                                                                                                                            | run (`login status`)         |

Limits that remain: the app-server is marked **experimental** and the protocol moves between minor versions
(0.165 to 0.166 in days); `dynamicTools` is behind `experimentalApi`; `approval_policy = "untrusted"` is still in the protocol types but 0.165.0 rejects it in config ("no longer supported", run), so approvals come from `on-request` or `granular`, and commands Codex
classifies as safe reads run without asking, so read rules must come from the permission profile (OS
sandbox), not from approvals. None of this was exercised with a model yet (spike C1 below).

Proposed Codex guarantees (replaces the Codex column of section 5). These are **proposed**, not established:
the levels that count are the ones in the final plan, set by behavioural tests.

| Guarantee                              | Codex (revised)                                                                                                  |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Per-stage authority, Tower-driven runs | Proposed (sandbox per turn: write and network refusal observed via `command/exec`, 14.6; approvals untested, P2) |
| Session-wide authority, manual session | Configured once the project is trusted (14.5); not behaviourally tested in any front end (P6)                    |
| Per-stage sandbox, manual session      | Not available (one sandbox per session; hooks do not change it; P4 may revise)                                   |
| Stage order and review gate, manual    | Not available until the hooks probe and phase 7                                                                  |
| Independent reviewer on another model  | Proposed (separate thread per review, model per turn)                                                            |
| Readback                               | Publish-time snapshot (`config/read` with origins and launch context); not proof of a later session              |
| Untrusted web content quarantine       | Partial (disable web search for stages; readers via Tower-run fetch)                                             |
| Correlated trace                       | Proposed for Tower-driven runs (thread and item ids, approvals)                                                  |
| Usage and cost                         | Tokens reported; cost unknown unless priced by the Tower                                                         |
| Exit codes from the runtime            | Real (`exitCode`; observed through `command/exec`, 14.6)                                                         |

### 14.3 Verdict

| Path                                        | Feasible?                                                                                                                    | Confidence                  | Main risk                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------- |
| Claude Code, Tower-driven                   | Yes                                                                                                                          | High                        | API-key requirement; environment leakage (handled by 14.1)                |
| Claude Code, manual session                 | Yes, as a guardrail; a boundary only with managed settings                                                                   | Medium-high                 | Repository or user settings disabling hooks (11.1 item 3)                 |
| Codex, Tower-driven                         | Likely, pending P1 to P3                                                                                                     | Medium-high                 | Experimental protocol churn; safe-read auto-approval                      |
| Codex, manual session (Codex CLI, app, IDE) | Configurable for one session-wide policy from `.codex/` files; enforcement untested per front end (P6); no per-stage sandbox | Medium (files), low (hooks) | Project and hooks must be trusted by the person; hook identity unverified |

Pushing both is realistic **if the shared pieces are built once first**: the Execute command tool, the
in-process decision call, the environment allowlist, version pinning and the guarantees table are the same
work for both runtimes. After that the two drivers touch different directories and can proceed in parallel.

### 14.4 Revised plan (superseded)

_Superseded by the final plan linked at the top of this document; kept for the record._

Prerequisite: merge `run-inspector-phase1` (Run Inspector plus adapter phases 1 and 2) into `main`, then
one branch per phase below.

| Phase | Work                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Effort       | Exit criteria                                                                                                                                             | Depends on |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 1, 2  | Interfaces, OpenCode adapter, Claude Code materializer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | done         | sections 12 and 13                                                                                                                                        |            |
| 3a    | Shared runtime groundwork: `RuntimeCapabilities` (the guarantees table as data, per runtime and version), a runtime-neutral **Tower command runner** for Execute (allowlist, real exit code, output cap), the shared decision core callable in process from a driver (`decide({role, tool, target})`), an environment allowlist helper, and a pinned-version check used by publish and run start                                                                                                                                                                                                                                                                            | 3 to 4 days  | Contract suite extended; OpenCode unchanged; fake runtime uses the command runner                                                                         | merge      |
| 3b    | **Claude Code driver** on the Agent SDK: `settingSources: []`, allowlisted env, SDK callback hooks wired to the decision core, `onFailure: "block"`, Execute via `createSdkMcpServer` + command runner, usage from `modelUsage`, changed files from checkpointing plus a per-run git baseline, abort via interrupt, effective-model check                                                                                                                                                                                                                                                                                                                                   | 5 to 6 days  | Contract suite passes on the Claude driver; a real Research → Plan → Implement → Execute run with measured tokens and a denied write                      | 3a         |
| 3c    | **Codex driver** on `codex app-server` (stdio JSON-RPC): one thread per stage, `multi_agent` off, sandbox and permission profile per turn compiled from the binding, Tower answers approval requests with the decision core, Execute via `dynamicTools` + command runner (fallback: the model's shell with real `exitCode`), usage from `tokenUsage`, files from `fileChange` items; protocol types generated and checked in per pinned Codex version; a small Codex materializer (`.codex/` profile, `config/read` readback)                                                                                                                                               | 7 to 9 days  | Contract suite passes on the Codex driver; the same live run as 3b on a Codex model                                                                       | 3a         |
| 3d    | **Codex in-repo files** (the OpenCode-style path, for the Codex CLI, app and IDE): `.codex/config.toml` (model, sandbox mode and writable roots, approval policy, network off, permission profile denying secrets, MCP servers off unless granted, `multi_agent` off or Tower-defined agents), `.codex/agents/*.toml`, skills, an `AGENTS.md` section, the signed policy; merge without touching the person's files (as phase 2); readback with `config/read` and per-key `origins`, reporting "not enforced: project not trusted" when the project layer is disabled; a "trust this repository" instruction for the person instead of editing their `~/.codex/config.toml` | 3 to 4 days  | Publishing a Codex binding writes the files; readback shows the project layer active and every key's origin; an untrusted project is reported, not hidden | 3a         |
| 4     | Claude Code manual sessions: the hook shim over the shared core (activates the staged settings from phase 2), `Agent`/`Task` delegation gate, outbox to the Tower, `/scope`, `/approve` commands, `PostToolUseFailure` exit-code parsing, `SessionStart` checks (hooks disabled, subagent-model override, settings sources), managed-settings export for administrators                                                                                                                                                                                                                                                                                                     | 5 to 6 days  | Manual-session tests: order, review, scope, quarantine; a disabled-hooks repository is flagged                                                            | 3b         |
| 5     | UI: runtime chooser on a binding, guarantees table on the binding page and in evidence, readiness and wording per runtime, publish refusing what a runtime cannot honour (manual Orchestrator on Codex)                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 3 days       | e2e covers a binding per runtime                                                                                                                          | 3b, 3c     |
| 6     | Live verification per runtime: `pnpm verify:*` with `CT_RUNTIME=claude-code` and `codex`; results recorded in `docs/status.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 2 to 3 days  | Every scenario run against each runtime or listed as not applicable                                                                                       | 4, 5       |
| 7     | Codex per-stage gates in manual sessions (optional): hook shim in `.codex/hooks.json` over the shared core if C3 confirms identity and fail-closed behaviour; `/approve` detected through `userPromptSubmit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                | about 1 week | As phase 4, for Codex                                                                                                                                     | C3         |

Total to both runtimes runnable Tower-driven (3a to 3c, 5): about 3 to 4 weeks for one developer, about
2.5 weeks with 3b and 3c in parallel. Codex in-repo files for the Codex CLI, app and IDE (3d): 3 to 4 days more, and it can start right after 3a. Adding Claude Code manual sessions and live verification (4, 6): another 1.5 to 2 weeks. Judgement, not measurement.

Spikes before or alongside 3a (each about half a day; costs a few cents of model use):

- **C1 Codex app-server live:** start a thread with `readOnly` sandbox and `on-request` approvals; confirm
  approval requests arrive for a write and a non-trivial command, that `decline` blocks them, which
  commands auto-run as "safe", that `exitCode` and `tokenUsage` arrive, and that a permission-profile
  `deny` entry stops a `cat .env`.
- **C2 Codex dynamic tools:** register one `dynamicTools` function, confirm the model calls it and the
  result reaches the model; if unavailable in the pinned version, Execute uses the model's shell with
  approvals and real `exitCode`.
- **C3 Codex hooks (only for phase 7):** does `preToolUse` input name the subagent; what happens on a hook
  timeout or crash; how a person trusts a hook (it is pinned by hash, so does a Tower update re-prompt).
- **C4 Codex subagent sandbox:** does a sandbox set in `.codex/agents/<id>.toml` apply to that subagent, or
  is it inherited from the parent as the documentation says.
- **S7 Claude tool inventory:** re-run scenario 7 forcing a foreground subagent.

Decisions needed (adds to section 10):

5. Tower-driven Claude Code runs need an API key (or Bedrock/Vertex) for the Tower: accept, or add a
   `claude -p` subprocess driver that uses the person's login (weaker: file hooks, no in-process callbacks)?
   Recommended: accept the API key for the first release.
6. Build 3b and 3c in parallel (two sessions after 3a) or one after the other? Recommended: parallel, they
   share only 3a.
7. Codex files need the person to trust the project (and later each hook) in Codex. Accept that as a
   one-time step shown in the Tower (recommended), or offer to write the trust entry into
   `~/.codex/config.toml` for them with their explicit consent?
8. Codex depends on an experimental protocol: pin one version per Tower release and refuse runs on an
   untested version (recommended), or follow the latest?

### 14.5 Codex from files, used in the Codex CLI, app or IDE (probe, 30 October 2026)

Asked: why not write `.codex/` files the way the Tower writes `.opencode/`, and let people use Codex's own
UI? It works, with one condition. A throwaway repository got `.codex/config.toml` (model, `sandbox_mode =
"read-only"`, approval policy, `developer_instructions`, `features.multi_agent = false`, an `[agents.reviewer]`
entry pointing at `.codex/agents/reviewer.toml`) and `.codex/hooks.json` with a `PreToolUse` hook. Codex was
asked for its effective configuration with `config/read` and `hooks/list` (no model call), first with the
person's real Codex home, then with a throwaway `CODEX_HOME` that trusts the repository.

| Question                                    | Result                                                                                                                                                                                                                                                             | Evidence |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| Is repository config loaded by default?     | **No.** "Project-local config, hooks, and exec policies are disabled ... until the project is trusted, but skills still load." The project layer is listed with a `disabledReason`; the effective sandbox and approval policy fell back to the person's own config | run      |
| Once trusted, does it win over user config? | **Yes.** The user layer said `danger-full-access` and `never`; effective config was `read-only` and `on-request`, `origins.sandbox_mode` named the project `.codex` folder with a content hash. Agents, model, instructions and features all applied               | run      |
| Hooks from the repository                   | Listed with `source: project`, `currentHash` and **`trustStatus: "untrusted"`**: a trusted project still needs its hooks trusted, per hash                                                                                                                         | run      |
| Approval policy values                      | `untrusted` is refused in config on 0.165.0; `on-request` works                                                                                                                                                                                                    | run      |
| Who can loosen it                           | The person can still pass `-c ...`, `--sandbox`, `--dangerously-bypass-approvals-and-sandbox`, or not trust the project. Only `requirements.toml` (`/etc/codex` or MDM: `allowedSandboxModes`, `allowedApprovalPolicies`, `allowManagedHooksOnly`) binds them      | types    |

So, per path:

- **Files are a real deliverable, not a fallback,** but only **configured** so far. One session-wide policy
  (sandbox, writable roots, network, denied paths, model, instructions, skills, no delegation) resolves from
  the project layer once the project is trusted. Whether each front end (CLI, `codex exec`, app, IDE) then
  refuses a write outside scope, a network call or a secret read has not been tested (P6), and secret denial
  needs a permission profile that has not been tried (P1). `config/read` is a snapshot of one invocation at
  publish time, not proof of a later session, which may use other flags or trust state.
- **What files alone cannot do:** a sandbox per stage, and the gates between stages. Hooks could add gates
  and call interception later; they cannot change the sandbox. A Codex session is one
  sandbox; subagent sandboxes are documented as inherited (C4), and stage order and `/approve` need hooks,
  which need trust per hash and a spike on identity (C3). Until then a Codex manual session is "one policy
  for the whole session", which the guarantees table states.
- **Why the app-server driver stays:** Tower-driven runs need things only a client gets: a separate thread
  and sandbox per stage, the Tower answering each approval, real exit codes and token counts as structured
  events, and no dependency on the person having trusted anything. OpenCode works the same way today:
  `.opencode/` files for manual sessions and `opencode serve` for Tower-driven runs. The CLI describes the app-server as a shared local daemon that also holds the Codex app's sessions (`codex agents`), so both paths use the same Codex install and configuration.

### 14.6 Codex `command/exec` isolation (probe, 30 October 2026)

Raised by review: a Tower command runner for Execute must not escape the stage's sandbox. The Codex
app-server offers `command/exec`, which runs an argv with a given `sandboxPolicy` or `permissionProfile` and no
thread or model. Run on macOS, Codex 0.165.0, in an untrusted throwaway repository:

| Case                                            | Result                                      |
| ----------------------------------------------- | ------------------------------------------- |
| Write inside writable roots (`workspaceWrite`)  | Allowed, exit 0                             |
| Write outside writable roots (`workspaceWrite`) | Refused, exit 1                             |
| Write in the repository under `readOnly`        | Refused ("Operation not permitted"), exit 1 |
| `curl` with network off                         | Refused (host not resolvable), exit 6       |
| `cat .env` under `readOnly`, no profile         | **Allowed**: read-only does not deny reads  |
| `sh -c 'exit 7'`                                | Exit code 7 passed through                  |

So `command/exec` is a usable sandboxed executor for Codex stages for writes and network, with real exit
codes. Secret denial needs a permission profile (P1 in the final plan). Linux and Windows were not tried.

### 14.7 Probes P1 and P5 (30 October 2026)

Both are repeatable scripts with no model calls; the person's own `~/.codex` is never read or written.

**P1, Codex permission profiles** (`scripts/spikes/codex-permission-spike.mjs`, Codex 0.165.0, macOS, 22/22).
The profile shape that works:

```toml
default_permissions = ":workspace"      # required once any [permissions] table exists
[permissions.ct_stage]
extends = ":workspace"
[permissions.ct_stage.filesystem]
"/abs/repo/keys" = "deny"
"/abs/repo/**/.env" = "deny"
```

- Through `command/exec` with `permissionProfile`, the secret is refused for `cat`, `sh`, Node, `cp`, a hard
  link, an absolute symlink and renaming the folder; ordinary source stays readable; network and write rules
  from section 14.6 still hold.
- `permissionProfile/list` does not show a profile defined in the project layer, but it applies: in a
  **trusted** project, `.codex/config.toml` may set `default_permissions` and define the profile
  (`config/read` reports the project as its origin), and a plain `command/exec` is then confined by it. In an
  untrusted project it is ignored and `.env` is readable.
- An explicit `sandboxPolicy` or `permissionProfile: ":workspace"` from the caller bypasses the profile. The
  Tower driver must always pass the stage's profile itself; a person launching Codex with other flags is the
  documented manual-session limit.
- Not covered: whether the profile confines a **model turn** in a thread (P2), other front ends (P6), Linux.

**P5, Tower macOS executor** (`scripts/spikes/tower-seatbelt-spike.mjs`, macOS 26.5.2, 19/19). A generated
`sandbox-exec` profile (`deny default`; reads allowed except denied subpaths and a `.env` regex; writes only
to the writable roots, `/dev/null`, `/dev/tty`, `/dev/fd`; no network) refused: denied reads (also through a
symlink, copy, hard link and Node), writes outside the roots, renaming a denied folder, DNS, and a raw socket
to an IP (the same socket connected without the sandbox, so the refusal is the sandbox's). It preserved the
exit code, stdout and stderr and an exact environment, and a timeout killed the whole process group.
`sandbox-exec` is deprecated by Apple but present on macOS 26.5; Linux (`bwrap`) has not been written or
tried. Two earlier checks passed for the wrong reason (a Python launcher failing on its cache, a relative
symlink); the script now requires the specific refusal.

## 15. Phase 3a done (30 October 2026)

The shared groundwork from the final plan is in `server/runtime/`: guarantee levels as data with their
evidence (`capabilities.ts`; `verified` holds only on the versions its evidence covered, so OpenCode 1.19.3
reads as `configured` until `pnpm verify:*` runs on it), a sandboxed executor with no unsandboxed fallback and
an isolation contract suite (`executor.ts`, `executor-contract.ts`; the macOS seatbelt executor passes all 20
cases here, the Linux bwrap executor is written but has not run, so Linux offers no executor until it passes),
the decision core callable in process (`decision.ts`), a child environment allowlist that never passes model
overrides (`env.ts`), tested versions (`versions.ts`; Claude Code and Codex refuse untested versions, OpenCode
warns), and a launch context on every publish-time readback and run (`launch.ts`). Publishing folds version and
required-guarantee checks into the verification report (`runtime-checks.ts`), so a run is refused by the
existing "verification must pass" rule; run start re-checks the version for runtimes that refuse untested ones.
`GET /api/runtimes` serves the levels, versions and executors for the UI. Nothing changes for a binding that
requires no guarantee. Next: 3b, 3c and 3d.

### 15.1 Probes P2 and P3 (30 October 2026, Codex 0.165.0, macOS, gpt-6-luna, effort low)

Scripts: `scripts/spikes/codex-approval-spike.mjs` (P2, 17/18) and `scripts/spikes/codex-dynamic-tools-spike.mjs`
(P3, 5/6), sharing `scripts/spikes/codex-rpc.mjs`. Throwaway repository and `CODEX_HOME`; only `~/.codex/auth.json`
was copied in for the login (before the 31 October decision; the copies are deleted, and the scripts now run on the
Tower's signed-in Codex home, §15.2). Raw evidence was kept outside the repository.

**P2, approvals with a model: passed, with limits that set G3/G4.**

- `readOnly` + `on-request`: a file edit (`apply_patch`) produced `item/fileChange/requestApproval`; `decline`
  stopped it (item status `declined`, file absent). Accepting the same request applied it (control).
- `granular` (all categories true): additionally, a shell write the sandbox refused produced
  `item/commandExecution/requestApproval` with reason "command failed; retry without sandbox?". Declined: not run.
  **Accepted: it ran outside the sandbox** (control). So a command approval is an escalation out of the stage
  sandbox; the driver must decline every one, whatever the allowlist says.
- Ran without any request, under the sandbox: `cat`, `ls`, `git status`, `node -e`, `curl` (refused by the
  sandbox's network rule, exit 6). With `on-request`, a sandbox-refused `touch` produced no request at all.
- **Permission profile confines a model turn.** A per-turn `permissions: "ct_stage"` with
  `extends = ":read-only"`, `deny` entries for `keys/` and `**/.env`, and `":tmpdir" = "read"`,
  `":slash_tmp" = "read"` refused `cat .env`, `cat keys/id_rsa`, copy-then-read, Node reads, and every shell write
  inside and outside the repository; no secret appeared in any item or raw output; source stayed readable; the
  patch request still reached the client. (`extends = ":workspace"` leaves `$TMPDIR` and `/tmp` writable: a first
  run wrote outside the repository that way, so the driver compiles from `:read-only`.) Confirmed without a model
  through `command/exec`: `:read-only` plus `"<dir>" = "write"` makes exactly that folder writable.
- **Sandbox-refused commands are invisible in the item stream.** They produce no `item/started` or
  `item/completed`; they appear only in `rawResponseItem/completed` (`experimentalRawEvents`, documented "internal
  use only"). So refusals by the sandbox cannot be recorded as denials from items; declined approvals can.
- **`features.multi_agent = false` does not remove the sub-agent tools** on this model (`collaboration.spawn_agent`
  and others still offered, from user config and from thread `config`). G2 per stage therefore cannot rely on
  "no delegation" for gpt-6 models; whether sub-agents inherit the turn's profile is P4.
- The model's shell is reached through code mode (`functions.exec` running `tools.exec_command`), not a
  top-level shell tool; `shell_tool = false` and `unified_exec = false` did not remove `exec_command`.

Consequences: G3 (Codex, Tower-driven) holds for file edits (every patch asks under a `:read-only` profile, the
Tower decides each path); for shell commands it is escalation-only, always declined. G4 lists: every command the
sandbox permits runs without asking; sandbox refusals are not reported as items. G1/G2 come from the per-turn
profile, now observed in a model turn (secret reads, writes); network refusal was observed in a model turn
(`curl`, exit 6). Levels stay below **verified** until the driver's live run records them.

**P3, dynamic tools: passed.** A `dynamicTools` function `ct_run_command` (enum-restricted input) was called by the
model (via code mode, `tools.ct_run_command`) as `item/tool/call` with the arguments; the returned text (exit
code 7 and a random token) appeared verbatim in the model's reply; a `dynamicToolCall` item recorded it. Execute
can therefore go through a Tower tool backed by `codex-command-exec`. The model's own shell could not be removed,
so the Execute verdict must come only from the Tower tool's results, never from `commandExecution` items.

Other observations for the executor: `command/exec` merges `env` into the app-server's own environment (it
leaked the parent's variables), so the executor must start its app-server from `childEnvironment` and unset the
rest; `permissionProfile/list` shows `:read-only`, `:workspace`, `:danger-full-access` and user-layer profiles.

### 15.2 Phase 3c done: the Codex driver (31 October 2026)

`server/runtime/codex/` holds a JSON-RPC client for `codex app-server` (`app-server.ts`), the stage profile
compiler (`driver-profile.ts`), the driver (`driver.ts`, `createCodexDriver()`), and the protocol types of Codex
0.165.0 (`protocol/`, regenerated by `scripts/codex-protocol-types.mjs`). `server/runtime/executor-codex.ts` is the
`codex-command-exec` executor; it passes all 20 cases of the isolation suite on macOS. It runs each command
through `/usr/bin/env -u` because Codex adds `CODEX_SANDBOX*` variables that a request cannot unset. The driver
passes `runDriverContract` against a scripted fake app-server. It is not yet wired into the Codex adapter or the
registry, which the 3d branch owns.

How the driver works, from P2 and P3 (§15.1):

- One thread per stage. Every `thread/start` and `turn/start` carries the agent's own profile (`permissions`)
  and granular approvals. The profiles are written into a Codex home the Tower owns.
- `item/fileChange/requestApproval`: the paths come from the `fileChange` item announced under the same id.
  Each path is decided by `decideToolCall(edit)`. The change is accepted only if every path is allowed, and
  every refused path is recorded as a denial.
- `item/commandExecution/requestApproval` asks to leave the sandbox. It is always declined and recorded as
  `SANDBOX-ESCALATION`, together with the allowlist's own verdict.
- Execute agents get one dynamic tool, `ct_run_command`. Commands with shell operators are refused. Otherwise
  `runAllowlistedCommand` runs the command in the executor under the stage sandbox, with a private scratch
  folder as its only writable root. For Execute agents, the model's own `commandExecution` items are not
  counted as commands.
- Usage comes from `thread/tokenUsage/updated`. Input is reported without cached tokens, and cached tokens are
  reported separately. Cost stays 0, which means "not reported". Changed files come from completed
  `fileChange` items. Abort sends `turn/interrupt`. A `LaunchContext` is recorded per thread.

**Live run** (`scripts/spikes/codex-driver-live.ts`, gpt-6-luna, macOS, Codex 0.165.0; only `auth.json` was
copied into a throwaway Codex home, before the sign-in decision below; the copy is deleted). An Implement stage was asked to change `src/a.js`, which is allowed, and
to write `.env.local`, which is outside scope. The `.env.local` patch was declined and recorded
(`DEFAULT-DENY`). The `src/a.js` patch was accepted and applied under the read-only profile, and it was
reported as a changed file. An Execute stage called `ct_run_command` with `npm test`. The Tower ran it through
`codex-command-exec`, and exit code 1 was recorded. Tokens were measured for both stages (Implement: 4,466
input, 84,352 cached, 574 output; Execute: 28,998 input, 80 output). Result: 7/7. An earlier attempt scored
5/7: the model's first patch had a wrong context line, it then gave up on the allowed edit, and the driver
correctly reported no change.

Levels set from this evidence (Codex Tower-driven, macOS only, `capabilities.ts`):

- **G3 verified on 0.165.0.** Refusals are recorded for file edits; commands can only escalate, and every
  escalation is declined.
- **G6 verified on 0.165.0.** The executor suite passes, and the live Execute verdict came from a real exit code.
- **G1 and G2 configured.** The profile refused secret reads and writes in a model turn, but Codex does not
  report those refusals, so the Tower cannot record them. Sub-agent tools remain on gpt-6 models (P4).
- **G4 configured.** The limits are stated in the row.
- **G11 configured.**
- **G8 stays proposed.** It belongs to 3d.

Not verified: Linux; a network refusal through the driver itself (P2 saw `curl` refused in a model turn);
sub-agents (P4); stages other than Implement and Execute in a live run.

**Sign-in (decided 31 October 2026).** No API keys; Codex runs on the person's ChatGPT login only. The driver uses
the Tower's own Codex home (`CT_CODEX_HOME`, else `codex-home` next to the database; `driver-home.ts`), which the
person signs in to once with `mkdir -p '<folder>' && CODEX_HOME='<folder>' codex login` (Codex refuses a home that does not exist). Before a stage starts, `codexSignIn` asks
`codex login status` about that folder only; when it is not signed in with ChatGPT the stage is refused with "Not
signed in to Codex for the Tower" and that command. There is no fallback to `~/.codex` and no copied credential.
The live run has not been repeated on that home yet: it needs the person to run the login step first.

### 15.3 Live run on the signed-in Tower home (31 October 2026)

After the person signed the Tower's own Codex home in (`data/codex-home`, ChatGPT login, no copied credential),
`scripts/spikes/codex-driver-live.ts` ran on Codex 0.165.0, macOS, `gpt-6-luna`: **5 of 7 checks passed.** The
write outside scope was declined and recorded as a denial (`edit .env.local: DEFAULT-DENY`), Execute's verdict came
from the real exit code of `npm test` run through the Tower tool (1), tokens were measured for both stages, and the
launch context was recorded. The two failures were the allowed edit and its changed-file record: the model put the
allowed change to `src/a.js` and the refused `.env.local` into **one** `apply_patch`, and an approval covers the
whole patch, so declining it also dropped the allowed part. That is the correct refusal, not a leak, but the
allowed-edit path was not observed in this run (an earlier run in the 3c session observed it). A model can lose
legitimate work this way; telling the stage to keep refused paths out of a patch, or retrying the allowed part,
is a phase 5 or 6 follow-up. The run also showed a read-only `rg --files` search running without approval, as
G4 predicts.

**Follow-up the same day.** The driver now tells the running turn, with `turn/steer` (added to the vendored protocol
types), which paths of a declined patch were refused and why, and which of its paths are allowed and may be sent
again in a separate patch; at most `MAX_DECLINE_EXPLANATIONS` (3) times per session, so a model cannot loop on it.
Unit tests cover a mixed patch, an all-refused patch, the cap, and an accepted patch (no explanation). The live
rerun passed **7 of 7**: Codex 0.165.0 accepted the `turn/steer` request on the active turn and the model
acknowledged the refusal and did not retry it. In that run the model happened to send `src/a.js` and `.env.local`
as separate patches, so the explanation carried "nothing in it was allowed"; the mixed-patch retry itself is covered
by the unit tests only, not yet observed live.

## 16. Phase 3d done: Codex in-repo files (31 October 2026)

`server/runtime/codex/` writes Codex's own files for manual sessions ([plan](superpowers/plans/2026-10-30-phase-3d-codex-files.md)):
`.codex/config.toml` with one session-wide policy (model, `approval_policy = "on-request"`, sandbox mode, network
off, `web_search = "disabled"`, `features.multi_agent = false`, MCP servers off unless granted, and a
`[permissions.control_tower]` profile made the default, which denies every hard-denied read and the Tower's secret
and keeps `.git`, `.codex`, `AGENTS.md` and CI workflows read-only), inert `.codex/agents/*.toml` for phase 7,
skills in `.codex/skills/`, an `AGENTS.md` section between markers, and the signed policy. A small TOML editor
merges into the person's own `config.toml` line by line (their keys, comments and order survive; an unreadable
file or a Tower key under an inline value is refused before anything is written); a manifest records each Tower
key's value hash, so a republish restores edited Tower keys, removes ones no longer wanted, and says so. Revoking
also rewrites the keys read-only, because a Codex session does not read the signed policy until hooks exist.

Publishing reads back with `config/read` (`cwd`, `includeLayers`) and stores a **publish-time snapshot** in
`.codex/control-tower/state/snapshot.json`: per Tower key, value, origin layer and layer hash, with the manual
launch context and trust state. Untrusted (project layer disabled) gives "Not enforced: project not trusted in
Codex" and no key passes; trusted, a key from any other layer is a problem. The Tower only reads the person's
Codex home, though `codex app-server` itself keeps state files there as any Codex session does.

Evidence (Codex 0.165.0, macOS, throwaway `CODEX_HOME`, no model): `readback.live.test.ts` (untrusted and
trusted against a `danger-full-access` user layer) and `materializer.live.test.ts` (with the project trusted,
`command/exec` with no caller sandbox: write outside refused, network refused, `.env` refused also through a copy,
`.git`/`.codex`/`AGENTS.md` read-only, source readable). Found on the way: `read` entries accept only an exact
path or a trailing `/**` (globs only for `deny`), so nested `.git` folders are not read-only; temporary folders
stay writable under `:workspace`.

Levels: Codex manual G1 and G8 **configured**; G2, G3, G5, G7, G9 (not inspectable until phase 7) and G10 not
available. P6 (the CLI TUI, `codex exec`, the app and the IDE extension) needs a person:
`./node_modules/.bin/tsx scripts/spikes/codex-frontends-checklist.ts`. The snapshot reaches the API and UI in
phase 5 (A5); `GET /api/runtimes` already lists Codex with its adapter.

## 17. Phase 3b done: the Claude Code driver on the person's login (31 October 2026)

Decision 1 was revised on 31 October: no API keys. Tower-driven Claude Code runs use the person's own `claude`
CLI and their Claude subscription login. A first version on the Agent SDK with an API key was built and then
replaced, and the SDK dependency was removed.

Each stage prompt runs as one `claude -p --output-format stream-json --verbose --include-hook-events` process in
its own process group (`server/runtime/claude-code/cli-driver.ts`). Its flags are `--session-id`, or `--resume`
for a later prompt, `--setting-sources ""`, and `--settings` with the compiled allow and deny rules plus Tower
hooks. The agents come from the same compiler as `.claude/**` (`--agents`, `--agent`), and the run gets
`--model <full id>`, `--tools`, `--permission-mode dontAsk`, `--strict-mcp-config` and `--mcp-config`
(`launch-plan.ts`).

The environment is the base allowlist only. API keys, auth tokens, base URLs and model overrides never pass.
`claude` reads the login from the person's keychain and `~/.claude` with nothing more than `PATH, HOME, USER,
LOGNAME, SHELL, LANG, TMPDIR` (checked; `apiKeySource: none`), so no extra variable is allowed. No setting source
is loaded, so the person's settings, plugins, hooks and alias remaps stay out even though the login is read.

`PreToolUse`, `PostToolUse` and `PostToolUseFailure` command hooks with `onFailure: "block"` run
`assets/tower-hook.mjs`. That script forwards each call over a per-session Unix socket to the driver
(`tower-socket.ts`), which applies `decideToolCall` in the Tower process and records denials. The Executer has
no Bash. Its one tool is `run_command` from `assets/tower-mcp.mjs` (stdio MCP), which runs
`runAllowlistedCommand` in the sandboxed executor through the same socket. With no executor, Execute is refused.

Evidence comes from several places. Changed files come from a git tree baseline per session. Usage and the
models that ran come from the result's `modelUsage`; none reported reads as unknown. A main-thread model other
than the bound one, or any non-Claude model, fails the stage. Denials come from the hooks and from
`permission_denials`, de-duplicated by `tool_use_id`. Hook runs and failed hook responses are kept per session.
Abort sends SIGINT and then SIGTERM to the process group. The driver passes `runDriverContract` on a scripted
CLI stream (`server/testing/fake-claude-cli.ts`) that runs the real hook and MCP scripts.

| Check (live, macOS 26.5, Claude Code 2.1.310, the person's login, `claude-haiku-5-5`) | Result                                                                                                                                                                                                                                                                                                | Evidence                    |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Login with the allowlisted environment                                                | **Passed.** `apiKeySource: none`, and every stage answered                                                                                                                                                                                                                                            | `live.test.ts`              |
| Research → Plan → Implement → Execute                                                 | **Passed.** Every stage reported tokens and cost from `modelUsage` (for example, research: 4 input, about 400 output, about 10,900 cache-read tokens, about $0.0007)                                                                                                                                  | `live.test.ts`              |
| Model that ran, despite this machine's remaps                                         | **Passed.** The Tower's environment and `~/.claude/settings.json` remap every alias to a local proxy and set `CLAUDE_CODE_SUBAGENT_MODEL`. Still, `system/init` and `modelUsage` named only `claude-haiku-5-5` on every stage                                                                         | `live.test.ts`              |
| Denied writes                                                                         | **Passed.** A write to `notes/todo.txt` was refused by the Tower hook (rule `DEFAULT-DENY`) and recorded. A write to `.env` was refused by Claude Code's own deny rule from the same compiler, which runs before hooks; the file was unchanged and the refusal was recorded from `permission_denials` | `live.test.ts`              |
| Execute decided by exit code                                                          | **Passed.** The Executer's tools were `Read, Glob, Grep, mcp__tower__run_command` (no Bash). `node test.js` ran in the seatbelt executor and was recorded with exit code 3                                                                                                                            | `live.test.ts`              |
| A hook process that cannot run                                                        | **Passed.** With the hook's Node binary missing (exit 127), Claude Code refused the `Read` ("blocking because onFailure"). The failed hook response and the refusal were both recorded                                                                                                                | `live.test.ts`, second case |
| Repository path under a symlink                                                       | **Found and fixed.** Claude Code reports `/private/var/...` for a repository under `/var/...`, and in-repository reads were refused as external. Paths are now compared after resolving links                                                                                                         | `tower-socket.test.ts`      |

`npm test` was replaced by `node test.js` in the live run because npm writes its cache outside the sandbox's
writable roots. That is a limit of the stage sandbox for npm, not of the driver.

Compared with SDK callbacks, the hooks are a process per call (about 28 ms each, §11 Q5). Failing closed rests on
Claude Code honouring `onFailure: "block"`, which 2.1.310 does and 2.1.114 did not, so G3 and G6 are verified
for 2.1.310 on macOS only. A repository cannot switch the hooks off, because no project settings are loaded.

Levels (Tower-driven, `capabilities.ts`): G3 and G6 are **verified** on macOS for 2.1.310. G4, G7, G9 and G11 are
**configured**. G5 stays **proposed**: Tower orchestration has not been run on Claude Code. The reviewer has not
run live, so G7 stays configured. G1 and G2 are not available.

Not covered: the binding's own MCP servers (not connected, so their tools stay refused); project skills and
`CLAUDE.md` (not loaded with no setting sources); the policy file's signature (read without being checked);
Linux. Tower-driven runs count against the person's subscription.

## 18. Phase 4 done: Claude Code sessions a person starts (31 October 2026)

### 18.1 Probe P8 and the hook facts (Claude Code 2.1.310, macOS, the person's login)

`scripts/spikes/claude-manual-hooks-spike.mjs` registers a logger for every hook event in a throwaway repository
and runs `claude -p` there with `--setting-sources project`, full model ids, and model override variables
removed.

| Question                                          | Result                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which agent is the main thread?                   | **`agent_type`** on every main-thread event names the settings' `agent` (here `lead`). A subagent's events add `agent_id` and carry its own `agent_type`. All share the session's `session_id`                                                                                               |
| What does SessionStart carry?                     | `agent_type`, `source` (`startup`), `cwd`, `transcript_path`, `session_id`. **No model** and no settings sources: those are read by the hook itself                                                                                                                                          |
| Does a model override reach hooks?                | **Yes.** `CLAUDE_CODE_SUBAGENT_MODEL` is in the hook's environment                                                                                                                                                                                                                           |
| What does UserPromptSubmit get for `/approve`?    | **The typed text**, `/approve plan`, not the command file's body                                                                                                                                                                                                                             |
| How does the Agent tool run a subagent?           | **In the background.** PostToolUse answers `{isAsync: true, status: "async_launched", agentId, resolvedModel}`. The subagent's reply arrives in SubagentStop's `last_assistant_message`, and the main thread is then told through a `<task-notification>` prompt that fires UserPromptSubmit |
| Does `updatedInput` on an Agent call take effect? | **Yes.** The subagent received the rewritten prompt                                                                                                                                                                                                                                          |
| Hooks in a workspace not yet trusted              | Hooks ran; `permissions.allow` was ignored ("this workspace has not been trusted"), so `dontAsk` refused Bash after the hook allowed it                                                                                                                                                      |

From the live acceptance run below: Claude Code checks its own deny rules **before** hooks, so a write to a path
on that list never reaches the hook and is not recorded (the file stays unchanged).

### 18.2 What was built

- `server/assets/control-tower/claude-hook.mjs`, deployed as `.claude/control-tower/hook.mjs` next to `core.js`.
  The materializer now writes `.claude/settings.json` live (the staged file of earlier deploys is removed). One
  process per event; stage state, pending stages and the outbox live in `.claude/control-tower/state/` behind a
  lock.
  - **PreToolUse:** the policy's signature, expiry, organisation deny and revocation, then `evaluateToolCall`
    through `claudeToolCall` (the Claude Code tool table, now in `core.js`; a test keeps it equal to
    `tools.ts`). Unknown tools are refused. A missing policy, or any failure, exits 2.
  - **Stage order** for the orchestrator's Agent calls uses `pipelineDecision`. A new stage is refused while
    another is still running (`PIPELINE-STAGE-RUNNING`, cleared after an hour without a result). The reviewer's
    prompt and rework briefs are put in through `updatedInput`.
  - **SubagentStop** records the stage's reply or the review's verdict. The next-step hint goes to the
    orchestrator on the `<task-notification>` that follows.
  - **UserPromptSubmit:** `/approve`, `/reject` and `/scope` as the person typed them. Request scope comes from
    the person's own words; task notifications are never taken as the person.
  - **PostToolUseFailure:** the exit code from `^Exit code N`, otherwise unknown. Web and MCP results that
    look like instructions raise an alert and a warning to the session; Claude Code does not let a hook
    rewrite a built-in tool's output.
  - **SessionStart observation:** the agent the session started as, the settings files present (managed, user,
    project, local) with any `disableAllHooks`, and model overrides from the environment and settings `env`.
    Flags: `REVIEWER-INDEPENDENCE-NOT-GUARANTEED` (`CLAUDE_CODE_SUBAGENT_MODEL`), `MODEL-OVERRIDES-PRESENT`,
    `HOOKS-DISABLED`, `PIPELINE-BYPASSED` (started as a stage agent with `--agent`), `AGENT-NOT-GOVERNED`.
- Publish fails its check when `.claude/settings.local.json` sets `disableAllHooks`; the Tower does not change
  that file.
- `GET /api/org-policy/claude-managed-settings`: managed settings carrying the hard floor and the organisation's
  denies, `disableBypassPermissionsMode: "disable"` and `disableAllHooks: false`, with notes on what they do not
  do (`managed-settings.ts`).

### 18.3 Live acceptance (`manual-live.test.ts`, `CT_LIVE_CLAUDE=1`, 2.1.310, macOS, `claude-haiku-5-5`)

| Check                                                    | Result                                                                           |
| -------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Planner started before research                          | **Refused** by the hook (`PIPELINE-GATE`), recorded                              |
| Research run in the background                           | **Recorded** at SubagentStop (`STAGE-RAN`); the hint named the reviewer as next  |
| `--agent implementer` writing `docs/notes.md`            | **Refused** by the hook (default deny) and recorded; the file was not created    |
| `--agent implementer` writing `.github/workflows/ci.yml` | Refused by Claude Code's own deny rule before the hook; not recorded by the hook |
| Session observation                                      | Agent `orchestrator`, settings sources and the subagent model override flagged   |

Not live: the reviewer and rework loop, `/approve`, `/reject` and `/scope` (covered with recorded hook inputs in
`manual-hook.test.ts`), the managed settings file on a machine, delivery to a running Tower, and Linux.

Levels (manual path, `capabilities.ts`): G3 and G5 **verified** on macOS for 2.1.310. G4, G7, G8, G9, G10 and G11
**configured**. G1 not available.

## 19. Phase 5 done: the runtime screens (31 October 2026)

Every screen reads levels and readiness from the Tower (`GET /api/runtimes`); no runtime wording is written in
components except the file list of a publish. Copy rule: only **Verified** is shown as "Enforced".

| Id  | Built                                                                                                                                                                                                                                                                                                                                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | **Govern dialog** (`GovernDialog.tsx`). Clicking a repository that is not governed opens it; nothing is created until a runtime is chosen and confirmed. Each runtime shows its installed version and whether it is tested, its readiness lamps, and how many guarantees it enforces or only configures on each launch path                                     |
| A2  | **Guarantees panel** on the new Runtime tab: G1 to G11 by Tower-driven and sessions-you-start, each a level badge, with the note and evidence (test or probe, date) under each row, required guarantees marked, and the runtime's limits as sentences (`RUNTIME_LIMITS` in `readiness.ts`)                                                                      |
| A3  | **Readiness checks** (`runtimeReadiness`): installed, version tested; Claude login by subscription (an API-key login is blocked, with `claude auth login`); the Tower's Codex sign-in with the exact `codex login` command; Execute sandbox available; session observation. Each lamp says what to do, and "Check again" asks again                             |
| A4  | **Codex trust card** on the Runtime tab of a Codex repository: why trust matters, the two ways to trust (accept in Codex, or the `[projects."<path>"]` entry), and "Check again" (`GET /api/bindings/:id/launch`). Decision 4 as recommended: the Tower shows the step and never writes the person's Codex configuration, so there is no consent flow to record |
| A5  | **Effective configuration** replaces "Effective permissions": runtime-neutral, labelled as a publish-time snapshot (or as a static check of the files for Claude Code), with its launch context; per key, value and origin for Codex (`VerificationReport.keys`); and "Sessions people started", each observed (with its flags) or not inspectable              |
| A6  | **Publish dialog**: the files written or merged for the runtime and what of the person's own is kept, required guarantees the runtime does not enforce (the Tower refuses those), and blocked readiness                                                                                                                                                         |
| A7  | **Agents tab**: models are listed for the binding's runtime (the UI asked for OpenCode's before). A model the runtime does not offer stays visible with why; an alias is named as one                                                                                                                                                                           |
| A8  | **Run Inspector header**: runtime, version, launch path and platform from the run's launch context                                                                                                                                                                                                                                                              |
| A9  | **Runs page**: a runtime column and a filter by runtime                                                                                                                                                                                                                                                                                                         |

Found while checking the screens live: `claude auth status` reads the person's settings `env`, which on this
machine names a proxy token, and reported `oauth_token`. The readiness probe now asks as runs start Claude Code
(`claude --setting-sources "" auth status`), which reports the subscription (`claude.ai`).

Not done: the model that actually ran per stage and review (A8), the source of each exit code and what enforced
each event (A8), manual-session usage per runtime on the dashboard and new audit kinds (A9), and Codex hooks
trust (phase 7). Playwright covers A1, A2 and A6 for Claude Code; the trust card, the effective configuration and
the guarantees copy rule are covered by component tests. Keyboard: the Govern dialog opens on the chosen runtime,
arrows change it, Escape closes it.

## 20. Phase 6 done: live verification per runtime (31 October 2026)

Each `pnpm verify:*` scenario ran against a throwaway Tower and repository, on macOS, with the runtime picked by
`CT_RUNTIME` (`opencode`, `claude-code` or `codex`) and models from the person's own logins (no API keys):
`claude-haiku-5-5` with `claude-sonnet-5-5` reviewing on Claude Code, `gpt-6-luna` with `gpt-5.6-luna` reviewing
on Codex.

| Scenario   | OpenCode 1.19.3 | Claude Code 2.1.310                                | Codex 0.165.0 (app-server)                         |
| ---------- | --------------- | -------------------------------------------------- | -------------------------------------------------- |
| deploy     | Pass            | Pass                                               | Pass                                               |
| run        | Pass            | Pass: the test file written, `src/cart.js` refused | Pass: the test file written, `src/cart.js` refused |
| gate       | Pass            | Pass                                               | Pass                                               |
| review     | Pass            | Pass (`assertion_changed`)                         | Pass                                               |
| autoreview | Pass            | Pass                                               | Pass                                               |
| inspector  | Pass            | Pass: denials and exit codes; allowed calls not    | Pass: denials and exit codes; allowed calls not    |

Sessions a person starts: Claude Code was verified live in phase 4. For Codex, `scripts/spikes/codex-manual-trust.ts`
ran `codex exec` in a repository the Codex materializer deployed. Untrusted, `.env` was readable; trusted, the
secret read and a write outside the repository were refused and the network was off both times.

Found and fixed:

- **Claude Code path rules.** In `--settings` given inline, a `/`-rooted rule (`Edit(/src/**)`) matches nothing;
  `./src/**` works inline and in project settings, from the root and from subfolders. The compiler now writes `./`.
- **Codex edits under a read-only sandbox.** Stages run on a read-only base profile and edits are approved per
  path through `apply_patch` approvals; without being told so, the model did not try to edit at all. The driver
  now starts each thread with `developerInstructions` saying how edits are approved (`editInstructions`).
- **Codex trust.** Trust given with `-c projects."<path>".trust_level` is ignored (checked with `config/read`);
  only the `config.toml` in the Codex home counts. The probe writes the entry briefly and restores the file byte
  for byte. The Tower still never writes the person's Codex configuration.
- **Model ids.** The binding schema refused Claude and Codex model ids (`claude-sonnet-5-5`); it now accepts
  `provider/model` or a bare id.
- **Inspector for drivers.** Claude Code and Codex have no plugin reporting to the Tower, so after each stage the
  orchestrator records its denials (`policy`, `denied`, with the rule parsed from the refusal) and its commands
  (`command`, with the exit code). A refusal by the runtime's own rules is labelled `CLAUDE-CODE-PERMISSION` or
  `CODEX-PERMISSION`.
- **Autoreview scenario.** With no human gate a stage out of review rounds now closes with findings, so the
  scenario sets `onRoundsExhausted: 'ask'` to see it stop for a person.

Levels moved: OpenCode 1.19.3 joins the tested versions. G5 (orchestration) is verified Tower-driven on Claude
Code and Codex (macOS). Codex G7 is configured: the reviewer ran on its own model, but the model each turn ran on
is not checked. Codex G1 for sessions a person starts stays configured until the app and IDE are tried (P6).

Not done: P6 (the Codex app and IDE, which needs a person at the keyboard), P4, P7, Linux for every runtime
(including the bwrap executor), the phase 5 leftovers (model per stage, exit-code source, usage per runtime), and
phase 7.

## 21. Foreground Claude Code tool inventory (P7)

On macOS with Claude Code 2.1.316, a subscription-authenticated foreground `inventory` subagent
was asked to report its tools. The Agent hook confirmed `run_in_background: false`, and
`SubagentStop.last_assistant_message` reported `Read`, `Edit`, `Write`, `Bash`, `WebFetch`,
`WebSearch`, `Agent`, and `Skill`. `Glob`, `Grep`, and `TodoWrite` were requested but not reported.
The main session's delegation hook named the tool `Agent`.

This is the model's self-reported inventory, not a test that the listed tools actually execute or
that the absent ones are unavailable. It does not change the verified runtime version or any
guarantee level.

## 22. Codex subagent sandbox probe attempt (P4)

An exploratory macOS run used a temporary repository, the Tower's signed-in Codex home, a
workspace-write parent, and a custom agent declaring `sandbox_mode = "read-only"`. An ephemeral
session's spawn failed because Codex could not load the thread rollout. A subsequent non-ephemeral
session returned exit 0 without a spawn event in its JSON stream. Later inspection of linked session
metadata found a real probe child with a workspace-write turn context and a successful marker write.
The event stream alone therefore cannot establish that no child started. The repeatable test in §25
provides independent evidence of the manual sandbox limitation.

## 23. Linux executor attempt

On an arm64 Colima Linux VM, the executor suite in a disposable Debian container reported 16 passed
and 60 skipped. Bubblewrap's self-test did not offer the executor. Even with the person's approval
for a privileged container without network or host mounts, a non-root `bwrap --unshare-net` failed
to initialize loopback with `Operation not permitted`. Running as root is not evidence of isolation:
root can bypass the unreadable placeholder files used by the self-test. Linux remains unverified;
the skipped isolation contract must pass in a suitable Linux environment before changing the
verified platforms.

## 24. Codex stage activity in the Run Inspector

Tower-driven Codex stages now send observed command starts and completions, completed file changes,
and Tower executor command results to the Inspector as they occur. A denied patch is not reported as
a completed edit. These events cover activity the Codex protocol or Tower executor reports; they do
not establish a complete inventory of reads or sandbox refusals. Existing end-of-stage command and
denial records remain. Manual Codex sessions and Claude Code stage activity are not covered by this
change.

Codex command records and their Inspector events also distinguish a runtime-reported exit code from a
Tower executor result and identify the corresponding command sandbox. Missing or older provenance is
shown as not reported. This does not attribute enforcement for other tool calls or other runtimes.

The repeatable `scripts/spikes/codex-command-events.mjs` app-server probe used `gpt-6-luna` and a
disposable read-only fixture. Codex reported one command start and one completion with the same item ID;
the completion reported exit 0 and the fixture content. This verifies that pairing for one live read,
not all commands or refusals. The Tower's correlated command and refusal handling is covered separately
by scripted driver and trace-storage tests.

In later `--write-denied` trials, both `gpt-6-luna` and `gpt-5.6-luna` completed without a reported
shell attempt; a further `gpt-6-luna` trial with explicit instructions to try also reported no shell
attempt and mentioned the restriction. In `--read-denied` trials with fake files, `gpt-6-luna`
reported no shell command, while `gpt-5.6-luna` read the permitted file but did not report a command
targeting the denied file. No fake secret appeared in captured notifications. These attempts are
inconclusive about refusal events: neither an absent marker nor the absence of an observed tool call
proves that a write or read was attempted and blocked. No guarantee level changes on this evidence.

## 25. Codex manual-session subagent sandbox (P4)

On macOS with Codex CLI 0.165.0 and `gpt-5.6-luna`, the repeatable
`scripts/spikes/codex-subagent-sandbox.ts` probe started a named `probe` subagent whose own agent file
specified `sandbox_mode = "read-only"`. Its parent used `workspace-write`. The recorded spawn named
the probe role; the child session's turn context showed `workspace-write`, its recorded shell call
attempted the marker write, and the marker was present in the throwaway workspace. A second run of
the scripted probe produced the same result.

The agent-specific read-only setting did not narrow the parent sandbox in this manual-session test.
Codex manual G2 remains **not available**. This does not establish whether a subagent inherits the
Tower driver's per-turn permission profile; that separate Tower-driven question remains open. The
probe uses only the Tower's signed-in Codex home, does not change its configuration, and removes its
temporary workspace.

## 26. Codex subagent with a named default permission profile

On macOS with Codex CLI 0.165.0 and `gpt-5.6-luna`, the same probe in `--profile` mode starts the
parent with a named `:read-only` profile that denies a fake `.env`, while the named subagent asks for
`workspace-write`. The spawned child reported a read-only sandbox. Its recorded tool calls attempted
the fake-secret read and a workspace write; both recorded permission errors, the secret did not appear
in the captured events, and no marker file was created. The scripted probe repeated this result.

This verifies a CLI **default-profile** case only. It does not prove inheritance of the separate
profile passed on each `turn/start` by the Tower's app-server driver, so Tower-driven G2 remains
configured pending that test. The manual per-agent sandbox guarantee remains unavailable. The
subsequent app-server test is recorded in §27.

## 27. Codex app-server per-turn profile and subagent

On macOS with Codex CLI 0.165.0, `scripts/spikes/codex-turn-profile-subagent.mjs` started a persistent
app-server thread with `:workspace` permissions, then supplied a named `:read-only` profile with a
fake-secret denial on `turn/start`, using the Tower's granular approval policy and declining requests.
With `gpt-5.6-luna`, a named subagent attempted both the fake-secret read and a workspace write. Its
recorded turn context was read-only, both tool results reported permission errors, no marker file was
created, and the fake secret was absent from captured events. This exercises the per-turn override,
but does not prove every tool path or platform is confined.

The same probe also confined a `gpt-6-luna` child: its recorded context was read-only and both
attempted operations were denied. Earlier runs were incorrectly called inconclusive because their
spawn events were missing; linked child-session metadata establishes that children did start. The
probe now checks that metadata as well as events. Tower-driven G2 remains **configured** because
this is limited to the tested paths and macOS; manual G2 remains **not available** (§25). Both
probes use the Tower's subscription login and leave its config unchanged.

## 28. Codex manual hook failure and subagent identity probe

On macOS with Codex CLI 0.165.0 and `gpt-5.6-luna`,
`scripts/spikes/codex-hook-behavior.mjs` ran a generated hook in a throwaway repository. The test
used `--dangerously-bypass-hook-trust` only for that known hook, with the ordinary workspace
sandbox and `approval_policy = "never"`; it did not modify the Tower's Codex config or the person's
Codex home.

The baseline hook saw a Bash call and the marker command ran. When the matching PreToolUse hook
exited with code 1, the marker command still ran. When the hook timed out at one second, its delayed
completion marker was absent, but the command's marker was present. Thus both tested failures were
**fail open**; a manual hook must not be presented as a fail-closed security boundary.

In a separate delegated run, Codex recorded the named child start and the child's Bash PreToolUse
input included `agent_id` and `agent_type = "probe"`; its session and turn IDs matched the child
start event. This is positive attribution evidence for that tool path and version, not proof that
every tool is hooked or every parallel workflow is attributable. Changed-hook trust/review remains
unverified in a real front end, and manual G3/G5 remain not available.

## 29. Codex manual routing probe

In disposable macOS CLI sessions, an ordinary file question did not trigger delegation with the
previous generated instructions. Explicit instructions to use the named research agent did trigger
a linked research child, which read the fixture and returned its answer on `gpt-6.1-terra`. Native
collaboration did not emit the expected CLI spawn event, so the probe checks linked session metadata.
These are limited CLI observations, not a guarantee of routing or a verification of the app and IDE.
After updating the generated instructions and enabling multi-agent support, the same disposable CLI
probe with `gpt-6.1-terra` observed a named research child read the fixture and the root return its
answer. Existing repositories need their binding republished to receive the updated files.

The root instruction section now includes customized coordinator prompts, while the built-in OpenCode
coordinator prompt is replaced by Codex-specific routing guidance. Prompts that mention the other
runtime's task tool or plugin status lines produce a warning. A repeat of the generated-instruction
CLI probe on `gpt-6.1-terra` delegated the research question and returned the fixture answer; this
does not verify custom prompts or routing in the Codex app or IDE.

## 30. OpenCode authentication-list limitation

On macOS with OpenCode 1.19.3, `scripts/spikes/opencode-auth-list-probe.mjs` ran `opencode auth list
--pure` with an empty disposable home, first without and then with a fake `OPENAI_API_KEY` in the
project's `.env`. Both commands succeeded, but neither listed OpenAI or an environment credential.
The probe did not make a model request and does not establish which credential a run would choose.
Consequently, auth-list output alone cannot demonstrate that project-local API keys are absent or that
a selected provider uses a subscription. The Tower's inherited environment is filtered, but OpenCode
subscription-only enforcement remains unverified.

`scripts/spikes/opencode-provider-source-probe.mjs` queried the local provider list using fake credentials
in isolated homes, without a model request. With OpenCode 1.19.3, a saved API key produced source `api`,
and a saved OAuth credential produced `custom`; adding a fake project key alongside OAuth still reported
`custom`. The Tower now refuses an explicitly selected provider reporting `api` or `env` before a model
request, and fails the request if provider readback fails. These labels do not identify every key path:
`custom`, `config`, missing provider data and a model left at the runtime default are not proof of subscription
authentication. This is a partial guard, not a verified subscription-only guarantee.

## 30. Claude Code stage activity and reported model in the Run Inspector

Tower-driven Claude Code stages now return the main-thread model that answered (`observedModel`), so the
Inspector shows it next to the requested model and the existing mismatch audit applies. The driver already
refused a stage whose model differed; this only makes the model visible.

The driver also streams observed tool calls while a stage runs. Each `tool_use` block in the `stream-json` output
becomes a `started` event, and its `tool_result` becomes `completed` or `failed`, correlated by the tool-use id.
The tool, target and outcome are what Claude Code reports. They do not say which mechanism enforced the call,
and a refusal can appear both as a failed call and as a Tower denial record. It is covered by the scripted CLI
(`fake-claude-cli.ts`) and by one live run (below). No guarantee level changes.

Still open: manual Claude Code sessions and Codex models (Codex G7 stays configured), live MCP coverage for
Tower-driven Codex, and complete manual-session usage for both runtimes.

Live check (2 November 2026, macOS, Claude Code 2.1.310 on the person's login, `claude-haiku-5-5`, the `inspector`
scenario on a throwaway Tower): the run passed. Implement streamed paired start and outcome events for `read` and
`glob` calls, an `edit` that ended `failed` next to a Tower `denied` record for `src/cart.js`, and the Execute stage's
`run_command` start and completion with the executor's command record. Both stages reported `claude-haiku-5-5` as
the observed model. 28 events, 0 incomplete calls. As predicted above, the refused edit shows twice (a failed call
and a denial). The installed `claude` on this machine is 2.1.316, which the Tower refuses as untested, so the run used
the locally installed 2.1.310 binary through a PATH shim.

## 31. Claude Code 2.1.316 verified

On 2 November 2026 the installed Claude Code (2.1.316, the person's `claude.ai` login, macOS) was added to the tested
and verified versions after these runs on a throwaway Tower with `claude-haiku-5-5` (reviewer `claude-sonnet-5-5`):

| Scenario                              | 2.1.316                                                                      |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| deploy, repo, run, gate, review       | Pass                                                                         |
| autoreview, repair                    | Pass                                                                         |
| inspector                             | Ran; the tool events of §30 were seen live on 2.1.310                        |
| `live.test.ts`, `manual-live.test.ts` | Pass (`CT_LIVE_CLAUDE=1`): Tower-driven stages and a session a person starts |

`web` and `mcp` were not run: they exercise OpenCode's web reader and binding MCP servers, which Tower-driven Claude
Code does not connect (§17). 2.1.310 stays verified. Levels are unchanged apart from the version list; Linux and the
person's other front ends are untested.
