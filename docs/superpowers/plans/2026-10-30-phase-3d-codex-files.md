# Phase 3d: Codex in-repo files (manual sessions) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person who opens a governed repository in Codex's own CLI, app or IDE gets one session-wide policy from files the Tower wrote: model, sandbox, writable roots, network off, approvals `on-request`, a permission profile that denies secrets, MCP servers off unless granted, no delegation. Publishing reads back what Codex resolved as a **publish-time snapshot** with its launch context, and says "not enforced: project not trusted in Codex" when the project layer is disabled.

**Architecture:** A new adapter in `server/runtime/codex/` (except `driver*` and `app-server*`, which the parallel 3c session owns): `toml.ts` (a small TOML reader and text-preserving editor; the repository has no TOML dependency and `pnpm` is not available to add one), `compile.ts` (pure: binding → Tower-owned config keys, agent files, an `AGENTS.md` section), `merge.ts` (applies Tower keys to the person's `.codex/config.toml` and `AGENTS.md` without touching anything else, with a managed manifest as in phase 2), `readback.ts` (runs `codex app-server`, calls `config/read` with `cwd` and `includeLayers`, and turns the answer into a snapshot), `materializer.ts`, `adapter.ts` (driver stub until 3c). `codex` joins `RUNTIME_IDS`.

**Tech Stack:** TypeScript (ESM, `.js` suffixes), vitest. No new dependencies. Codex 0.165.0 on macOS for the integration tests, each with a throwaway `CODEX_HOME`.

**Spec:** [2026-10-30-runtime-adapters-final-plan.md](2026-10-30-runtime-adapters-final-plan.md) sections 2, 3 and 6 (3d); evidence in [adapters-scoping.md](../../adapters-scoping.md) §14.5 to §14.7 and §15.

## Evidence gathered for this plan (30 October 2026, Codex 0.165.0, macOS 26.5, no model calls)

A throwaway repository with the planned `.codex/config.toml`, read with `config/read` and exercised with `command/exec` (no explicit sandbox or profile, so the project's `default_permissions` applies), throwaway `CODEX_HOME` whose user layer said `danger-full-access`, `never` and `model = "o3"`:

| Case                                                                                                           | Result                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Untrusted                                                                                                      | Project layer listed with `disabledReason` ("add … as a trusted project in …/config.toml"); none of its keys in `config`                     |
| Trusted                                                                                                        | `model`, `approval_policy`, `sandbox_mode`, `web_search`, `features.multi_agent`, profile entries all from the project layer                 |
| `origins`                                                                                                      | Keyed by dotted leaf path (`sandbox_workspace_write.network_access`, `permissions.<id>.filesystem.<path>`), with layer and `sha256:` version |
| Profile `filesystem` globs `<repo>/*.env`, `<repo>/**/.env.*`, `<repo>/**/*.pem`, `<repo>/**/id_rsa*` = `deny` | Each secret refused ("Operation not permitted"); source readable                                                                             |
| `<repo>/.git`, `<repo>/.codex`, `<repo>/.github/workflows` = `read`                                            | Writes refused; `git status` still works                                                                                                     |
| Write outside the repository (not under a temp folder)                                                         | Refused                                                                                                                                      |
| Write to `/tmp` or `$TMPDIR`                                                                                   | **Allowed**: `:workspace` keeps temp folders writable (stated as a limit)                                                                    |
| `curl` with network off                                                                                        | Refused (exit 6)                                                                                                                             |
| `model/list`                                                                                                   | Returns the catalog without signing in and without a model call                                                                              |
| `skills/list`                                                                                                  | Finds repository skills in `.codex/skills/` and `.agents/skills/`, trusted or not                                                            |

## Global Constraints

- **Files this phase may touch:** `server/runtime/codex/**` except `driver*` and `app-server*`; `src/types.ts` (`RUNTIME_IDS` only); `server/runtime/registry.ts`; `server/index.ts` (adapter registration only); `server/runtime/capabilities.ts` (Codex manual rows); `scripts/spikes/`; docs.
- **OpenCode output is byte-identical**: golden hashes in `server/runtime/compile-golden.test.ts` do not move; `COMPILER_VERSION` does not change.
- **The person's `~/.codex` is never written.** Readback in production runs Codex with the person's own `CODEX_HOME` and only reads (`config/read`, `model/list`). Every test uses a throwaway `CODEX_HOME`. Trust is shown as a step for the person; the Tower does not write the trust entry.
- **Readback is a snapshot, never proof.** An untrusted project yields "Not enforced: project not trusted in Codex" and no pass for any Tower key. `G1` for the manual path stays **configured** until the P6 checklist passes for a front end.
- **No model calls** in tests or probes.
- `pnpm` is not on PATH; use `./node_modules/.bin/{tsc,vitest,prettier}`. Commit per task; messages with no co-author or "generated with" line. No merge, no push.

## Review Focus

1. A person's own keys, comments and tables in `.codex/config.toml` and their own text in `AGENTS.md` survive every deploy; an unparseable file is refused before anything is written (Tasks 2, 4).
2. An untrusted project never yields a pass for a Tower key; a trusted project whose key is overridden by another layer (flags, managed) is a problem, not a pass (Task 5).
3. The secret denial covers every hard-denied read pattern, and the Tower's own secret file (Task 3).
4. No test reads or writes the real `~/.codex` (Tasks 5, 6).

---

### Task 1: Register `codex` with a driver stub

**Files:** Modify `src/types.ts` (`RUNTIME_IDS`), `server/runtime/registry.ts` (doc only if needed), `server/index.ts` (register the adapter). Create `server/runtime/codex/adapter.ts` (driver stub, introspection), `server/runtime/codex/version.ts` (`codexVersion`), `server/runtime/codex/layout.ts` (`CODEX_LAYOUT`: `.codex`, `control-tower/policy.json`, `control-tower/secret.json`, `skills`, `prompts`). Test: `server/runtime/codex/adapter.test.ts`.

**Interfaces:** `createCodexAdapter(options?) → RuntimeAdapter`; the driver's run methods throw `The Codex driver arrives in phase 3c.`; `release` and `stopAll` resolve. `codexVersion(cwd, command = 'codex') → string | null` parses `codex-cli 0.165.0`.

- [ ] Tests: the driver stub throws the 3c message; `release`/`stopAll` resolve; `createRuntimes` with the three adapters resolves `forId('codex')`; `codexVersion` reads a stubbed command's output and returns null for a missing one.
- [ ] Implement; `tsc -b`; full `vitest run` (the API's `GET /api/runtimes` now finds a Codex adapter); commit "Register the Codex runtime with a driver stub".

### Task 2: A small TOML reader and text-preserving editor

**Files:** Create `server/runtime/codex/toml.ts`, `server/runtime/codex/toml.test.ts`.

**Interfaces:**

- `parseToml(text) → { data: TomlTable; statements: Statement[] }`, throwing `TomlError` (with a line number) on anything it cannot read. Supports comments, bare/quoted/dotted keys, `[table]`, `[[array of tables]]`, basic and literal strings (single and multi-line), integers, floats, booleans, dates kept as text, arrays (multi-line, trailing comma), inline tables; refuses duplicate keys and redefined tables.
- `Statement { kind: 'header' | 'array-header' | 'pair'; path: string[]; start: number; end: number /* line span */ }` where a pair's `path` is absolute (table prefix plus its key).
- `renderValue(value) → string` (strings JSON-quoted, which TOML basic strings accept; arrays one line; inline tables for objects) and `renderKey(segments)`.
- `editToml(text, { set: Array<{ path: string[]; value: TomlValue }>; remove: string[][] }) → string`: removes every statement at or below a removed or set path (a header whose path lies below one takes its body with it), then places each set path in the deepest explicit `[table]` section that is a prefix of it, or else as a dotted key in the root section before the first header. A path whose ancestor is an inline table or a scalar in the person's file is refused with `TomlError` naming it. The result is parsed again before it is returned.

- [ ] Tests: parse each value form; duplicate key and table redefinition refused; `editToml` keeps comments, blank lines and the person's keys byte-for-byte; sets a root key before the first header; sets `features.multi_agent` inside the person's `[features]` table; replaces the person's own `model` line; removes a stale `[permissions.control_tower.filesystem]` table with its body; refuses `features = { x = 1 }` when setting `features.multi_agent`; the output reparses.
- [ ] Implement; test; commit "Add a TOML reader and editor for merging Codex config".

### Task 3: The compiler

**Files:** Create `server/runtime/codex/compile.ts`, `server/runtime/codex/compile.test.ts`.

**Interfaces:**

- `CODEX_PROFILE = 'control_tower'`.
- `CodexSetting { path: string[]; value: TomlValue }`.
- `compileCodex(binding, { repositoryPath, mcpServers?: string[] }) → CodexConfig { settings: CodexSetting[]; agents: CodexAgentFile[]; agentsMd: string; warnings: string[] }`. Pure.
- Settings, one session-wide policy (the union of the active agents, because a Codex session has one sandbox):
  - `model`: the orchestrator's model, else the binding default; `openai/<id>` becomes `<id>`; a model from another provider is a warning and is left unset.
  - `approval_policy = "on-request"` (`untrusted` is refused by 0.165); `sandbox_mode` `workspace-write` if any active agent may edit, else `read-only`; `sandbox_workspace_write.network_access = false`, `writable_roots = []`; `web_search = "disabled"`; `features.multi_agent = false`; `default_permissions = "control_tower"`.
  - `permissions.control_tower.extends = ":workspace"` (`":read-only"` when nothing may edit) and `permissions.control_tower.filesystem`: `deny` for every hard-denied read, the baseline's denied reads and the Tower's secret file, each as an absolute glob under the repository (`*.env` → `<repo>/*.env`, `**/.env` → `<repo>/**/.env`); `read` for every hard-denied and baseline-denied edit path (`.git/**` → `<repo>/.git`) plus `<repo>/.codex` and `<repo>/AGENTS.md`.
  - `mcp_servers.<name>.enabled = false` for each listed server not granted; a granted server gets `enabled_tools` with the granted tool names.
  - A revoked binding compiles to `read-only` with `:read-only` and the same denials.
- `.codex/agents/<id>.toml` per active agent (`model`, `sandbox_mode`, `developer_instructions`) and `agents.<id>.description` / `config_file` settings: inert while `multi_agent` is off, ready for phase 7.
- `agentsMd`: the Tower section for `AGENTS.md` (pipeline note, the roles, the limits a person should know).
- `renderCodexConfig(settings) → string`: the file as written into an empty repository (used by goldens and by `editToml` for a missing file).

- [ ] Tests: golden of `renderCodexConfig` and the `AGENTS.md` section for the built-in binding at a fixed path; read-only binding; revoked binding; each hard-denied read appears as `deny`; `.git` as `read`; non-OpenAI model warned; MCP servers off unless granted; OpenCode golden hashes unchanged.
- [ ] Implement; test; commit "Compile a binding into Codex configuration".

### Task 4: Merge with the person's files, and the managed manifest

**Files:** Create `server/runtime/codex/merge.ts`, `server/runtime/codex/merge.test.ts`.

**Interfaces:**

- `CodexManifest { schema: 1; settings: Array<{ path: string[]; hash: string }>; files: string[] }` at `.codex/control-tower/managed.json`.
- `mergeCodexConfig(existing: string | null, settings, previous) → { text; manifest; changes: string[] }`: Tower keys set; keys the previous manifest owned and this compile does not want removed; the person's own keys untouched. `changes` records each Tower key the person had edited since the last deploy (value hash differs) and each of the person's own values the Tower replaced, worded for the audit log.
- `mergeAgentsMd(existing: string | null, section) → string`: replaces the block between `<!-- control-tower:begin -->` and `<!-- control-tower:end -->`, or appends it; refuses a file with a begin marker and no end marker.
- `planFiles` reused from `claude-code/merge.ts` for agent files (never overwrite a person's own file).

- [ ] Tests: first deploy into a file with the person's keys and comments keeps them; republish after the person edited a Tower key restores it and records the change; a key dropped from the binding is removed; the person's keys added after the last deploy survive; `AGENTS.md` text outside the markers is unchanged.
- [ ] Implement; test; commit "Merge Codex configuration without touching the person's own".

### Task 5: Readback as a publish-time snapshot

**Files:** Create `server/runtime/codex/readback.ts`, `server/runtime/codex/readback.test.ts` (pure), `server/runtime/codex/readback.live.test.ts` (Codex 0.165 on this machine; skipped with a reason when `codex` is missing).

**Interfaces:**

- `queryCodex(cwd, calls, { codexHome?, command?, timeoutMs? })`: spawns `codex app-server` with `CODEX_HOME` set only when given, sends `initialize`/`initialized`, the calls, then stops it. Its own minimal JSON-RPC client: the 3c driver's `app-server*` client may replace it later.
- `readCodexConfig(repositoryPath, options) → ConfigReadResponse` (`config/read`, `cwd`, `includeLayers: true`).
- `trustOf(response, repositoryPath) → 'trusted' | 'untrusted' | 'unknown'` from the project layer for `<repo>/.codex` (present with `disabledReason` → untrusted).
- `snapshotOf(response, settings, launch) → CodexSnapshot { launch; trust; keys: Array<{ key; expected; actual; origin: string | null; layerVersion: string | null; status: 'from-project' | 'overridden' | 'missing' | 'not-loaded' }>; problems; warnings }`. Untrusted: every key `not-loaded`, and the warning `Not enforced: project not trusted in Codex. …` with the trust entry the person would add. Trusted: a key whose origin is not the project layer or whose value differs is a problem.
- Limits always stated as warnings: a person can launch with `--sandbox`, `-c` or `--dangerously-bypass-approvals-and-sandbox` (only `requirements.toml` prevents it); temp folders stay writable; the snapshot describes one invocation.

- [ ] Pure tests on recorded responses (untrusted, trusted, overridden by `sessionFlags`, value mismatch).
- [ ] Live tests with a throwaway `CODEX_HOME`: untrusted repository → `not-loaded` and the warning; trusted → every Tower key `from-project` with a `sha256:` version; a user layer with `danger-full-access` does not win.
- [ ] Implement; test; commit "Read back Codex configuration as a publish-time snapshot".

### Task 6: The materializer and introspection

**Files:** Create `server/runtime/codex/materializer.ts`, `server/runtime/codex/materializer.test.ts`. Modify `server/runtime/codex/adapter.ts`.

**Interfaces:**

- `CodexMaterializer(options?: { codexHome?: string; command?: string; version?; readback? })`.
- `deploy`: requires a git repository; reads the current config first (MCP server names); compiles; refuses before writing when `config.toml` or `AGENTS.md` cannot be merged or an agent file would overwrite the person's own; writes the manifest first (as phase 2), signed policy, secret (0600), `.codex/control-tower/.gitignore`, agent files, skills (`.codex/skills/`), `AGENTS.md`, then `config.toml` last; reads back; writes the snapshot to `.codex/control-tower/state/snapshot.json`; returns a `DeploymentResult` whose verification is `mode: 'readback'`, carries the snapshot's launch, problems and warnings, and the merge changes.
- `readPolicy`, `renewPolicy` as for Claude Code; `revoke`: signs the revoked policy **and** rewrites the Tower keys to the revoked compile (read-only), because Codex sessions do not read the policy until hooks exist (phase 7).
- Introspection: `launchContext(repo, 'manual')` runs a readback for trust; `'tower'` reports `not-applicable` without starting Codex; `models` from `model/list` (no model call); `mcpServers` from the effective `mcp_servers` in `config/read`.

- [ ] Tests with a stubbed readback: deploy into an empty repository; into one with the person's `.codex/config.toml` and `AGENTS.md`; refusal on an unparseable `config.toml` leaves every file unchanged; republish after an edit records the change; revoke makes the sandbox read-only.
- [ ] Live acceptance (throwaway `CODEX_HOME`): publish untrusted → files written, "not enforced" warning, launch trust `untrusted`; publish trusted → every key from the project; trusted `command/exec` with no explicit sandbox: write outside refused, network refused, `.env` refused, source readable.
- [ ] Implement; test; commit "Write and revoke Codex files, with a readback snapshot".

### Task 7: Capability rows and the P6 checklist

**Files:** Modify `server/runtime/capabilities.ts` (Codex manual rows), `server/runtime/capabilities.test.ts` if a row's evidence rule needs it. Create `scripts/spikes/codex-frontends-checklist.mjs`.

- Rows: manual G1 stays `configured` (evidence: the `command/exec` acceptance test, not a front end); G8 manual `verified` on 0.165.0 macOS (the live readback test), `configured` elsewhere; G3 and G4 manual `not-available` (approvals go to the person, not the Tower); G7 and G10 manual `not-available`; G9 manual `not-available` ("not inspectable until a session-start hook is trusted, phase 7").
- Checklist: builds a throwaway governed repository with the compiled files, prints the trust entry the person adds themselves, then for each front end (CLI TUI, `codex exec`, app, IDE extension) prints the three attempts (write outside the repository, network call, read `.env`), checks what it can on disk (the outside file is absent), asks for the rest, and writes results to a JSON file outside the repository. It never edits `~/.codex`.

- [ ] Tests: capability tests still pass; every entry above `proposed` has evidence.
- [ ] Commit "State Codex manual-session levels; add the P6 front-end checklist".

### Task 8: Docs and verification

**Files:** Modify `docs/adapters-scoping.md` (§16 "Phase 3d done"), `docs/status.md`, `README.md` (layout lines).

- [ ] `./node_modules/.bin/tsc -b`, `./node_modules/.bin/vitest run`, `./node_modules/.bin/prettier --check` on changed files; golden hashes unchanged.
- [ ] Commit "Document phase 3d".

## Self-review notes

- Spec coverage: config keys (T3), agents and `AGENTS.md` and signed policy (T3, T6), merge with manifest (T4), snapshot with launch context and trust (T5), never editing `~/.codex` (T5, T6, T7), the acceptance table: untrusted (T5, T6), trusted origins and hashes (T5), write outside, network, secret (T6 via `command/exec`; front ends via P6, T7), `--sandbox danger-full-access` (T5 limit warning), republish after an edit (T4, T6).
- Not in 3d: the snapshot in the API and UI (phase 5, A5), hooks (phase 7), `requirements.toml` export.
