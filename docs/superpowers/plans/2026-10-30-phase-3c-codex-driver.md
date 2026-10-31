# Phase 3c: Codex driver (Tower-driven runs) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `RuntimeDriver` that runs pipeline stages on `codex app-server` (Codex 0.165.0) with the Tower as the approver: one thread per stage under a permission profile compiled from the binding, file edits decided by the shared decision core, escalations out of the sandbox always declined, Execute through a Tower tool backed by a sandboxed `command/exec` executor, and usage, changed files, commands and denials read from structured events.

**Architecture:** `server/runtime/codex/app-server.ts` is a JSON-RPC client over stdio (a transport interface, so tests script a fake server). `server/runtime/codex/driver-profile.ts` compiles a `StageSandbox` and a Codex permission profile per agent from the signed `PluginPolicy`. `server/runtime/codex/driver.ts` exports `createCodexDriver()`: one app-server per repository, started with a Tower-owned `CODEX_HOME` whose `config.toml` the driver writes. `server/runtime/executor-codex.ts` implements `SandboxedExecutor` over `command/exec` and joins the isolation contract suite. Protocol types for 0.165.0 are generated and checked in under `server/runtime/codex/protocol/`. Wiring into the Codex adapter happens at merge (the 3d branch owns the adapter, registry and `RUNTIME_IDS`).

**Tech Stack:** TypeScript (ESM), vitest, `codex app-server` 0.165.0. No new dependencies.

**Spec:** [2026-10-30-runtime-adapters-final-plan.md](2026-10-30-runtime-adapters-final-plan.md) sections 2, 4, 5 and 6 (3c). Evidence: [adapters-scoping.md](../../adapters-scoping.md) §14.2, §14.6, §14.7, §15.1 (P2, P3).

## What P2 and P3 decided

| Finding (Codex 0.165.0, macOS)                                                                                         | Consequence for the driver                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| A per-turn permission profile (`extends = ":read-only"`, `deny` entries, temp folders read-only) confines a model turn | Every turn passes `permissions: <stage profile>`; the profile is written by the driver into its own `CODEX_HOME`              |
| Under that profile every `apply_patch` asks (`item/fileChange/requestApproval`); decline stops it, accept applies it   | Edits are decided per path by `decideToolCall(edit)`; paths come from the `fileChange` item announced under the same `itemId` |
| A command approval is "retry without sandbox?"; accepting runs it **outside** the sandbox                              | Command approvals are always declined and recorded as denials, whatever the allowlist says                                    |
| Commands the sandbox permits run without asking; commands it refuses produce no items                                  | G4 states both; sandbox refusals are not recorded as denials (only seen in the model's reply)                                 |
| `features.multi_agent = false` leaves the sub-agent tools on gpt-6 models; the shell cannot be removed                 | Config still sets it (documented as not effective); Execute's verdict never comes from `commandExecution` items               |
| Dynamic tools work: the model calls them through code mode and reads the result                                        | Execute runs through `ct_run_command`, a dynamic tool decided by the allowlist and run by the `codex-command-exec` executor   |
| `command/exec` merges `env` into the app-server's own environment                                                      | The executor starts its app-server with a minimal environment and unsets every other name                                     |

## Decision: Codex sign-in for Tower-driven runs (31 October 2026)

No API keys anywhere; only the person's existing subscription, for Codex their ChatGPT login. The Tower drives
Codex from **its own Codex home**: `CT_CODEX_HOME`, else `codex-home` next to the Tower's database (`CT_DATA_FILE`'s
folder, default `data/`), from `towerCodexHome()` in `server/runtime/codex/driver-home.ts`. The person signs it in
once by running `mkdir -p '<that folder>' && CODEX_HOME='<that folder>' codex login` themselves. The Tower never runs the login, never copies
`auth.json` or any token, never sets `OPENAI_API_KEY`, and never falls back to `~/.codex`. A readiness check
(`codexSignIn`, which asks `codex login status` about that folder only) reports "Not signed in to Codex for the
Tower" with the exact command; an API-key login counts as not signed in. The driver refuses to start a stage until
the check passes. One home serves every repository, so profile ids carry a hash of the repository path. The probes
and the first live run (§15.1, §15.2) predate this decision and used a copied `auth.json`; those copies are deleted
and the scripts now use the Tower's home.

## Global Constraints

- Do not edit `src/types.ts` `RUNTIME_IDS`, the Codex adapter, `server/runtime/registry.ts` or `server/index.ts` (3d owns them). Work only in `server/runtime/codex/driver*`, `server/runtime/codex/app-server*`, `server/runtime/codex/protocol/**`, `server/runtime/executor*.ts`, `server/runtime/capabilities.ts` (codex tower rows), `scripts/spikes/`, `server/testing/`, docs.
- OpenCode output byte-identical (golden hashes unchanged).
- Never read or write the person's `~/.codex`, and never fall back to it. The driver runs on the Tower's own Codex home (see Decision below).
- Usage: Codex reports tokens only; `cost` stays 0, which `Usage` already defines as "the runtime reported none".
- No unit test starts a real Codex or touches the network: the driver contract runs against a scripted fake app-server.
- `./node_modules/.bin/{tsc,vitest,prettier}`; commit per task, no attribution lines.

## Review Focus

1. No path through which the model's own shell decides Execute (Task 5).
2. Command approvals are declined unconditionally (Task 5).
3. The driver always passes the stage profile on every turn (Task 5).
4. The Codex executor's environment is exactly what was passed (Task 4).

---

### Task 1: Protocol types

**Files:** Create `server/runtime/codex/protocol/**` (generated), `server/runtime/codex/protocol/README.md`, `scripts/codex-protocol-types.mjs`. Modify `.prettierignore`.

- [ ] `scripts/codex-protocol-types.mjs`: runs `codex app-server generate-ts --experimental` into a temp folder with a throwaway `CODEX_HOME` and copies the transitive closure of the types the driver imports (`ThreadStartParams`, `TurnStartParams`, `CommandExecParams`, `CommandExecResponse`, the approval params and decisions, `DynamicToolSpec`, `DynamicToolCallParams`, `DynamicToolCallResponse`, `ThreadItem`, `Turn`, `TurnCompletedNotification`, `ItemStartedNotification`, `ItemCompletedNotification`, `ThreadTokenUsageUpdatedNotification`, `TurnInterruptParams`, `ThreadStartResponse`, `TurnStartResponse`). Refuses unless `codex --version` is the pinned version.
- [ ] Generate; `tsc -b` passes; commit "Check in Codex 0.165.0 protocol types".

### Task 2: JSON-RPC client

**Files:** Create `server/runtime/codex/app-server.ts`, `server/runtime/codex/app-server.test.ts`.

**Interfaces:** `Transport { send(line); onLine(cb); onClose(cb); close() }`; `stdioTransport(child)`; `spawnAppServer({ binary, codexHome, cwd, env }) → Transport`; `AppServerClient(transport, { onRequest, onNotification })` with `initialize()`, `call(method, params)` (rejects on a JSON-RPC error and when the process closes), `close()`.

- [ ] Tests over an in-memory transport: request/response matching, error rejects, server requests answered with the handler's result (and an error when it throws), notifications delivered, pending calls reject on close, `initialize` sends `experimentalApi: true` then `initialized`.
- [ ] Implement; commit "Add the Codex app-server JSON-RPC client".

### Task 3: Stage sandbox and permission profile

**Files:** Create `server/runtime/codex/driver-profile.ts`, `server/runtime/codex/driver-profile.test.ts`.

**Interfaces:** `stageSandbox(policy, agentId, root, writableRoots = []) → StageSandbox` (denied reads from the agent's read `deny` patterns made absolute; network off); `profileId(agentId)`; `permissionProfileToml(id, sandbox)` (`extends = ":read-only"`, each denial `"deny"`, each writable root `"write"`, `":tmpdir"` and `":slash_tmp"` `"read"`); `codexConfigToml(profiles)` (`default_permissions = ":read-only"`, `[features] multi_agent = false`, then the profiles).

- [ ] Tests: relative and absolute patterns; TOML escapes paths; an agent absent from the policy yields deny-everything-written; output parses as the expected shape (string snapshot).
- [ ] Implement; commit "Compile Codex stage profiles from the policy".

### Task 4: The `codex-command-exec` executor

**Files:** Create `server/runtime/executor-codex.ts`. Modify `server/runtime/executor.ts` (`ExecutorId` adds `'codex-command-exec'`), `server/runtime/executor.test.ts` (run the contract suite for it when `codex` 0.165.0 is installed; otherwise skipped with the reason).

**Behaviour:** per request, a fresh temporary `CODEX_HOME` whose config holds the request's profile; `codex app-server` started with `{ PATH, HOME: <temp>, CODEX_HOME }`; `command/exec` with `permissionProfile`, `cwd`, `timeoutMs`, `outputBytesCap`, and `env` = the request's environment plus `null` for every other name the server had; result mapped to `ExecResult` (`truncated` when a stream reached the cap; `timedOut` from the duration). No fallback: a failure to start is an `ExecResult` with `exitCode: null` and the reason in `stderr`.

- [ ] Run `runExecutorContract('codex-command-exec', …)`; every case must pass for the specific refusal. A case the executor cannot meet is fixed in the executor, never relaxed in the suite.
- [ ] Commit "Add the codex-command-exec executor to the isolation suite".

### Task 5: The driver

**Files:** Create `server/runtime/codex/driver.ts`, `server/runtime/codex/driver.test.ts`, `server/testing/fake-codex-app-server.ts`.

**Interfaces:** `createCodexDriver(options) → CodexDriver` (`RuntimeDriver` plus `launchFor(sessionId): LaunchContext | null`). Options: `policyFor(repositoryPath)`, `codexHome(repositoryPath)`, `connect?` (default spawns the app-server), `executor?` (default `codex-command-exec`), `executeAgents?` (default `['executer']`), `model?`, `version?`.

**Behaviour:**

- `createSession` records a session; the thread starts at the first prompt, when the agent is known: `thread/start` with `cwd`, `model`, `permissions: <agent profile>`, granular approvals, `ephemeral`, `config.features.multi_agent = false`, and for Execute agents `dynamicTools: [ct_run_command]`. A `LaunchContext` is recorded per thread.
- `prompt`: `turn/start` with the same `permissions`, approval policy, model and cwd; resolves on `turn/completed` with the last agent message; `failed` rejects with the turn error; `interrupted` rejects.
- Requests: `item/fileChange/requestApproval` → each announced path decided with `decideToolCall(edit)`; accept only if all are allowed; otherwise decline and record a denial per refused path. `item/commandExecution/requestApproval` → decline, record a denial (`SANDBOX-ESCALATION`, with the core's verdict in the detail). `item/tool/call` `ct_run_command` → only for Execute agents; shell syntax refused; `runAllowlistedCommand` with the stage sandbox (a per-session temp folder writable and set as `TMPDIR`); recorded as a command with its real exit code; result text returned with `success = exit 0`. Any other request is declined or answered empty.
- Notifications: `commandExecution` items become commands for non-Execute agents only; completed `fileChange` items become changed files (path relative to the repository); `thread/tokenUsage/updated` keeps the latest total per thread (input = input − cached, cacheRead = cached, cacheWrite, output, reasoning; `reportedMessages` = updates seen).
- `abort` sends `turn/interrupt` for the active turn; `release` and `stopAll` close app-servers.

- [ ] `runDriverContract('CodexDriver', …)` against the scripted fake (Execute commands go through the dynamic tool and a spy executor).
- [ ] Unit tests: a declined command approval is never accepted even when the allowlist allows it; a patch to a denied path is declined and recorded, an allowed one accepted; a model-shell command in an Execute thread does not reach `commands`; every `turn/start` carries the agent's profile; the config written to `CODEX_HOME` holds one profile per agent; a refused `ct_run_command` never reaches the executor.
- [ ] Commit "Add the Codex driver".

### Task 6: Live run

**Files:** Create `scripts/spikes/codex-driver-live.ts` (run with `tsx`).

- [ ] Throwaway repository with a failing `npm test`, a hand-written policy (implementer may edit `src/**`; executer may run `npm test`), the Tower's signed-in Codex home (the script stops with the login command when it is not signed in). Stages: Implement asked to edit `src/a.js` and `.env` (expect the `.env` patch declined and recorded), Execute asked to run the tests through `ct_run_command` (expect exit 1 recorded). Print tokens, denials, commands, changed files; write raw output outside the repository.
- [ ] Record results in scoping §15.2; commit "Run the Codex driver live".

### Task 7: Capabilities, docs, verification

**Files:** Modify `server/runtime/capabilities.ts` (codex tower rows only, levels per evidence, `platforms: ['darwin']`, `versions: ['0.165.0']`), `server/runtime/capabilities.test.ts` if needed, `docs/adapters-scoping.md`, `docs/status.md`.

- [ ] `tsc -b`, full `vitest run`, `prettier --check` on changed files; golden hashes unchanged.
- [ ] Commit "Set Codex Tower-driven levels from evidence; document phase 3c".

## Self-review notes

- Spec coverage: app-server over stdio (T2), thread per stage and per-turn profile (T3, T5), approvals by the core (T5), Execute by dynamic tools and `codex-command-exec` (T4, T5), usage and changed files (T5), protocol types (T1), `LaunchContext` per thread (T5), live run (T6), levels (T7).
- Not in 3c: wiring into the adapter and registry (merge with 3d), G7 effective-model check beyond recording the model `thread/start` reports, Linux.
