# Phase 3a: shared runtime groundwork Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The pieces both new drivers (3b Claude Code, 3c Codex) and the Codex files path (3d) need, built once: guarantee levels as data, a sandboxed command executor with an isolation contract suite, the shared decision core callable from a driver, a child-process environment allowlist, version pinning, and a launch-context record on every readback and run.

**Architecture:** New runtime-neutral modules in `server/runtime/`: `capabilities.ts`, `executor.ts` (+ `executor-contract.ts`), `decision.ts`, `env.ts`, `versions.ts`, `launch.ts`. Adapters gain one introspection method (`launchContext`). Publishing folds version and requirement checks into the existing `VerificationReport`, so the existing "run start requires a clean verification" rule refuses runs too. Nothing changes for an OpenCode binding that requires nothing.

**Tech Stack:** TypeScript (ESM, `.js` suffixes), vitest, zod. No new dependencies. macOS `sandbox-exec`; Linux `bwrap` when present.

**Spec:** [2026-10-30-runtime-adapters-final-plan.md](2026-10-30-runtime-adapters-final-plan.md) sections 2, 5 and 6 (3a); evidence in [adapters-scoping.md](../../adapters-scoping.md) §14.6 and §14.7.

## Global Constraints

- **OpenCode output is byte-identical**: golden hashes in `server/runtime/compile-golden.test.ts` do not move; `COMPILER_VERSION` does not change.
- **No behaviour change for existing bindings.** A binding requires no guarantee unless `requiredGuarantees` is set. OpenCode version drift is a **warning**, not a refusal (installed here: 1.19.3; README verified on 1.18.23). Refusal for untested versions applies to `claude-code` (and `codex` once it exists).
- **No unsandboxed executor.** `availableExecutors()` returns only executors whose self-test passed on this machine.
- Levels follow final plan section 2. The seeded capability table states only what evidence supports; every entry above **Proposed** names its evidence.
- `pnpm` is not on PATH here; use `./node_modules/.bin/{vitest,tsc,prettier}`.
- Commit per task on `runtime-3a`; messages with no co-author or "generated with" line.

## Review Focus

1. The executor refuses to exist rather than run unconfined (Task 3).
2. The isolation suite checks the specific refusal, not just a non-zero exit (lesson of P5) (Task 4).
3. A denied command never reaches the executor (Task 5).
4. No secret value is ever logged by the environment helper, only variable names (Task 2).
5. OpenCode publishing and runs behave as before (Tasks 6 to 8).

---

### Task 1: Guarantee levels as data

**Files:** Create `server/runtime/capabilities.ts`, `server/runtime/capabilities.test.ts`. Modify `src/types.ts` (types, `Binding.requiredGuarantees?`), `server/schemas.ts` (accept the field).

**Interfaces:**

- `GUARANTEE_IDS = ['G1' … 'G11'] as const`, `GuaranteeId`, `GUARANTEES: Record<GuaranteeId, {title, mechanism}>`.
- `LEVELS = ['not-available', 'proposed', 'configured', 'verified'] as const` (ordered), `Level`.
- `LaunchPath = 'tower' | 'manual'`.
- `CapabilityEntry { runtime: RuntimeId | 'codex'; path: LaunchPath; guarantee: GuaranteeId; level: Level; platforms?: NodeJS.Platform[]; versions?: string; note: string; evidence: string | null }`.
- `CAPABILITIES: CapabilityEntry[]` seeded from the evidence to date.
- `levelOf(runtime, path, guarantee, {platform, version}) → {level, entry | null}` (absent entry = `not-available`).
- `requirementProblems(binding, ctx) → string[]`: each required guarantee whose level on the Tower-driven path is below `verified`, worded for a person.

- [ ] Write tests: ordering of levels; an unknown guarantee is not available; platform filter (a macOS-only entry does not apply on linux); `requirementProblems` empty when nothing is required; names the guarantee and level when unmet; every non-`proposed`/`not-available` seed entry has evidence.
- [ ] Implement; run `vitest run server/runtime/capabilities.test.ts`; typecheck.
- [ ] Commit "Add guarantee levels as data".

### Task 2: Child-process environment allowlist

**Files:** Create `server/runtime/env.ts`, `server/runtime/env.test.ts`.

**Interfaces:** `childEnvironment(base: NodeJS.ProcessEnv, options: { allow?: string[]; set?: Record<string,string> }) → { env: Record<string,string>; dropped: string[] }`. Always kept when present: `PATH, HOME, USER, LOGNAME, SHELL, LANG, TERM, TMPDIR, TZ` and `LC_*`. Everything else dropped unless in `allow`. `set` wins. `MODEL_OVERRIDE_VARIABLES` lists `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_SUBAGENT_MODEL`, `OPENAI_BASE_URL`; these are dropped **even if** listed in `allow` (they are what silently changed the model in §14.1).

- [ ] Tests: default keeps the base set and `LC_ALL`; drops `ANTHROPIC_MODEL` and an unknown secret; `allow` keeps a named key; model overrides cannot be allowed; `set` overrides; `dropped` holds names only (assert no value appears in it).
- [ ] Implement; test; commit "Add the child-process environment allowlist".

### Task 3: The sandboxed executor

**Files:** Create `server/runtime/executor.ts`.

**Interfaces:**

- `StageSandbox { writableRoots: string[]; deniedReads: string[] /* absolute paths or globs with ** */; network: boolean }`.
- `ExecRequest { argv: string[]; cwd: string; env: Record<string,string>; sandbox: StageSandbox; timeoutMs: number; outputCap: number }`.
- `ExecResult { exitCode: number | null; signal: string | null; stdout: string; stderr: string; durationMs: number; timedOut: boolean; truncated: boolean; executor: string }`.
- `SandboxedExecutor { id: 'tower-seatbelt' | 'tower-bwrap'; run(request): Promise<ExecResult> }`.
- `seatbeltProfile(sandbox) → string` (pure; from the P5 spike, `deny default`, reads allowed except denied paths, writes only to roots plus `/dev/null`, `/dev/tty`, `/dev/fd`, network only when allowed; denials repeated last).
- `bwrapArguments(sandbox, cwd) → string[]` (pure; `--ro-bind / /`, `--bind` each writable root, `--tmpfs` over each denied directory and `--ro-bind /dev/null` over each denied file found, `--unshare-net` when network is off, `--die-with-parent`, `--new-session`).
- `createSeatbeltExecutor()`, `createBwrapExecutor()`: spawn detached, kill the process group on timeout, cap output.
- `availableExecutors(platform = process.platform) → Promise<SandboxedExecutor[]>`: each candidate runs a self-test (a denied read must fail with a permission error and a permitted read succeed); a failing or missing tool yields nothing. Cached per process.
- Glob denied paths: seatbelt compiles `**` to a regex; bwrap expands them against the filesystem at run start (documented: files created later under a glob are not covered on Linux).

- [ ] Pure tests in Task 4's file for `seatbeltProfile` and `bwrapArguments` (run on every platform).
- [ ] Implement; typecheck.

### Task 4: The isolation contract suite

**Files:** Create `server/runtime/executor-contract.ts`, `server/runtime/executor.test.ts`.

`runExecutorContract(name, make: () => Promise<SandboxedExecutor | null>)` builds a temporary repository and checks, each by its specific refusal: permitted read works; denied read refused (direct, via `sh`, via Node, via copy, via hard link, via absolute symlink, nested glob); write inside a root works; write outside the roots refused and the file absent; renaming a denied folder refused; network refused (a raw socket to an IP fails with `EPERM`/`ECONNREFUSED`-class error, and a control socket outside the sandbox is attempted to label "no network on this machine" instead of passing); exit code 7 preserved; stdout and stderr captured; environment exactly as passed; timeout kills the process tree; output cap truncates and says so. When `make()` returns null the suite is skipped with the reason.

- [ ] Write the suite and `executor.test.ts` running it for seatbelt (darwin) and bwrap (linux, when `availableExecutors` offers it), plus the pure profile and argument tests.
- [ ] Run on this Mac: seatbelt suite must pass; bwrap skipped with a reason.
- [ ] Commit "Add the sandboxed executor and its isolation contract suite".

### Task 5: Decision core callable from a driver

**Files:** Create `server/runtime/decision.ts`, `server/runtime/decision.test.ts`.

**Interfaces:**

- `NeutralTool = 'read' | 'edit' | 'shell' | 'fetch' | 'search' | 'delegate' | 'skill' | 'mcp'`.
- `decideToolCall(policy: PluginPolicy, agentId: string, root: string, call: { tool: NeutralTool; target: string; mcpTool?: string }) → { allowed: boolean; ruleId: string; detail: string; target: string }`. Maps to `evaluateToolCall` in `assets/control-tower/core.js`. An agent absent from the policy is refused (`AGENT-NOT-IN-POLICY`).
- `runAllowlistedCommand({ policy, agentId, root, executor, argv, sandbox, env, timeoutMs, outputCap }) → { decision, result: ExecResult | null }`: decides `shell` on the joined command first; a refusal returns `result: null` without spawning.

- [ ] Tests using `compilePluginPolicy` on a built-in binding: implementer edit inside allowed path allowed and outside refused; executer allowlisted command allowed, `git push` refused; research web fetch refused; unknown agent refused; a refused command never reaches a spy executor; an allowed one does.
- [ ] Implement; test; commit "Make the decision core callable from a driver".

### Task 6: Version pinning

**Files:** Create `server/runtime/versions.ts`, `server/runtime/versions.test.ts`. Modify `server/runtime/claude-code/verify.ts` (import `compareVersions` from here; keep its export for existing tests).

**Interfaces:** `compareVersions(a, b)`; `TESTED_VERSIONS: Record<'opencode' | 'claude-code' | 'codex', { tested: string[]; minimum?: string; onUntested: 'warn' | 'refuse' }>` with OpenCode `['1.18.23']`/warn, Claude Code `['2.1.310']`, minimum `2.1.310`/refuse, Codex `['0.165.0']`/refuse; `versionCheck(runtime, installed: string | null) → { status: 'tested' | 'untested' | 'below-minimum' | 'unknown'; action: 'none' | 'warn' | 'refuse'; message: string | null }`.

- [ ] Tests: each status; unknown version refuses for refuse-runtimes and warns for OpenCode; message names both versions.
- [ ] Implement; test; commit "Pin tested runtime versions".

### Task 7: Launch context

**Files:** Create `server/runtime/launch.ts`, `server/runtime/launch.test.ts`. Modify `src/types.ts` (`LaunchContext`; `VerificationReport.launch?`; `Run.launch?`), `server/runtime/types.ts` (`RuntimeIntrospection.launchContext(repositoryPath, path)`), `server/runtime/opencode.ts`, `server/runtime/claude-code/adapter.ts`, `server/runtime/registry.ts` (`staticRuntimes` stub), `server/orchestrator.ts` (record `run.launch` at start; failure to describe leaves it absent and is audited, never fails the run).

**Interfaces:** `LaunchContext { runtime; version: string | null; binary: string | null; platform; arch; launchPath: 'tower' | 'manual'; cwd; configHome: string | null; trust: 'trusted' | 'untrusted' | 'not-applicable' | 'unknown'; at: string }`. `describeLaunch(input) → LaunchContext` (pure, fills `platform`, `arch`, `at`). `whichBinary(name, env)` resolves from `PATH` without running a shell.

- [ ] Tests: `describeLaunch` fills defaults; OpenCode adapter returns runtime `opencode` with the version from `openCodeVersion` (stubbed); an orchestrator run with a throwing `launchContext` still starts and has no `launch`.
- [ ] Implement; full suite; commit "Record the launch context of readbacks and runs".

### Task 8: Publish and run checks, and the runtimes API

**Files:** Create `server/runtime/runtime-checks.ts`, `server/runtime/runtime-checks.test.ts`. Modify `server/index.ts` (publish, run start, `GET /api/runtimes`), `src/types.ts` (`RuntimesResponse`), `src/api.ts` (`runtimes()`), `server/api.test.ts`.

**Interfaces:** `applyRuntimeChecks(report: VerificationReport, { binding, launch, platform, executors }) → VerificationReport`: sets `launch`; version `refuse` → problem and `ok: false`; `warn` → warning; `requirementProblems` → problems and `ok: false`. `GET /api/runtimes` → for each runtime: id, installed version and `versionCheck`, Tower-driven and manual capability rows for this platform, and the executors available on this machine.

- [ ] Tests (pure): untested Claude Code version makes `ok` false; untested OpenCode version only warns; unmet requirement makes `ok` false; launch attached.
- [ ] API tests: publish of an OpenCode binding with the fake runtime still verifies; `GET /api/runtimes` lists the three runtimes; run start refuses when a refuse-runtime's installed version changed to an untested one since publish.
- [ ] Implement; full suite; commit "Check versions and required guarantees at publish and run start".

### Task 9: Seam, docs, verification

**Files:** Modify `server/runtime/seam.test.ts` (add the new modules to `RUNTIME_NEUTRAL`), `docs/adapters-scoping.md` (note 3a done), `docs/status.md`, `README.md` (layout lines for the new modules).

- [ ] Run `./node_modules/.bin/tsc -b`, `./node_modules/.bin/vitest run`, `./node_modules/.bin/prettier --check .`; golden hashes unchanged.
- [ ] Commit "Guard the new runtime-neutral modules; document phase 3a".

## Self-review notes

- Spec coverage: capabilities (T1), executor and suite (T3, T4), decision core (T5), environment (T2), version pinning (T6), launch context on readback and runs (T7, T8), publish refusal for an unmet G6 on a platform without an executor (T1 + T8: G6's level depends on `executors`).
- Not in 3a: wiring Execute to the executor (3b, 3c), Codex entries beyond the seed (3c), UI (phase 5).
