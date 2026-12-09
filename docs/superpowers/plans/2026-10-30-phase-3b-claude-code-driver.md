# Phase 3b: Claude Code driver (Tower-driven runs) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Revised 31 October 2026.** The first version drove Claude Code through the Agent SDK with an API key (tasks 1 to 10, done on this branch). The user then decided: **no API keys; Tower-driven runs use the person's Claude subscription login through the `claude` CLI.** Tasks R1 to R7 below replace the SDK driver. Modules that do not depend on the SDK (`tools.ts`, `models.ts`, `baseline.ts`) are kept; the SDK dependency is removed.

**Goal:** The Tower runs pipeline stages on the person's logged-in `claude` CLI, headless, with every tool call decided by the shared decision core before it runs (failing closed), Execute decided by real exit codes from the sandboxed executor (the Executer has no Bash), changed files from a per-session git baseline, usage and the effective model from `modelUsage` ("unknown, not zero"), and abort by signal.

**Architecture:** `server/runtime/claude-code/`:

- `launch-plan.ts` (pure): binding + stage → CLI arguments, the Tower settings JSON (permission rules from `compileClaudeCode`, Tower hooks with `onFailure: "block"`), `--agents` JSON, the MCP config, and the allowlisted environment.
- `tower-socket.ts`: a per-session Unix socket the driver serves. Hook and MCP processes send it tool calls; it applies `decideToolCall` and `runAllowlistedCommand` in the Tower process and records denials and commands as evidence.
- `assets/tower-hook.mjs`, `assets/tower-mcp.mjs`: dependency-free scripts Claude Code starts. The hook forwards `PreToolUse`/`PostToolUse`/`PostToolUseFailure` input to the socket and prints the decision; any failure exits 2 (blocking). The MCP server speaks MCP over stdio with one tool, `run_command`, forwarded to the socket.
- `cli-driver.ts`: `ClaudeCliDriver implements RuntimeDriver`. Spawns `claude` in its own process group, reads `stream-json`, keeps the `system/init` and `result`, and serves the socket for the session.
- A scripted fake of the CLI stream in `server/testing/fake-claude-cli.ts` that runs the real hook script and talks to the real socket.

**Tech Stack:** TypeScript (ESM), vitest, Node `net` (Unix sockets), the person's `claude` 2.1.310 (version-pinned by `versions.ts`).

**Spec:** [2026-10-30-runtime-adapters-final-plan.md](2026-10-30-runtime-adapters-final-plan.md) sections 2, 5 and 6 (3b, revised); evidence in [adapters-scoping.md](../../adapters-scoping.md) §11, §11.1, §14.1, §15, §16.

## Global Constraints

- **No API keys or auth tokens.** The child environment is `childEnvironment` with no extra names: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` and every model-override variable are dropped. The login comes from the person's own keychain and `~/.claude` (checked 31 October: `claude -p` authenticates with only `PATH, HOME, USER, LOGNAME, SHELL, LANG, TMPDIR`; `apiKeySource: none`). No extra variable is needed.
- **Isolation from the person's settings:** `--setting-sources ""`, `--strict-mcp-config`, Tower `--settings` only. The login is read from `~/.claude`, but user settings (alias remaps, plugins, hooks) are not.
- **One compiler:** agents, tools and rules come from `compileClaudeCode`; the driver only narrows them (Executer: no Bash, plus `mcp__tower__run_command`).
- **Fail closed:** the hooks use `onFailure: "block"`; the hook script exits 2 on any error; the socket refuses unknown tools and agents; no executor means Execute is refused, never run on Bash.
- **Full model ids only**; the stage fails if `modelUsage` names a main model other than the bound one.
- **Version:** the CLI on PATH must pass `versionCheck('claude-code', …)` (2.1.310); `onFailure: "block"` is not honoured on older versions.
- OpenCode output byte-identical. Touch only `server/runtime/claude-code/**`, `server/runtime/capabilities.ts` (claude-code rows), `server/testing/` fakes, `package.json`/`pnpm-lock.yaml`, docs, and the binding lookup line in `server/index.ts`. Commit per task, no attribution lines.

## Review Focus

1. A hook process that crashes, cannot reach the socket or times out blocks the call (R2, R3).
2. No credential variable ever reaches `claude` or a command (R4).
3. The Executer has no Bash in `--tools`, agent tools or allow rules (R4).
4. Abort reaches the whole process group (R5).

---

### Tasks 1 to 10 (first version, Agent SDK)

Done on this branch, then superseded by R1 to R7: the SDK pin, SDK options, SDK callback hooks, the SDK MCP tool and the SDK driver are removed. `tools.ts`, `models.ts` and `baseline.ts` (Tasks 2 and 6) stay.

### Task R1: Revise the plan documents

- [ ] Final plan decision 1 and section 3b; this plan. Commit "Revise phase 3b: the person's Claude login through the CLI".

### Task R2: The Tower socket

**Files:** Create `tower-socket.ts`, `tower-socket.test.ts`.

**Interfaces:** `serveTowerSocket({ path, policy, root, mainAgent, command?: { executor, sandbox, env, agentId } })` → `{ close(), denials: HookDenial[], commands: CommandRecord[], events: HookEvent[] }`. Requests (one JSON line each): `{ kind: 'hook', input }` → `{ decision: 'allow' | 'deny', reason? }` (`PreToolUse` decides via `toNeutral` + `decideToolCall`; post events are recorded and allowed); `{ kind: 'run', argv }` → `{ exitCode, stdout, stderr, ... }` or `{ refused, rule }`.

- [ ] Tests: allowed edit, `.env` denied and recorded, subagent decided as itself, unknown tool denied, `git push` refused without spawning, command exit code recorded, malformed request answered with an error.

### Task R3: Hook and MCP scripts

**Files:** Create `assets/tower-hook.mjs`, `assets/tower-mcp.mjs`, `scripts.test.ts`.

- [ ] Tests spawning the real scripts: allow prints nothing and exits 0; deny prints `permissionDecision: "deny"`; an unreachable socket exits 2; the MCP server answers `initialize`, `tools/list` (one tool) and `tools/call` with the socket's result.

### Task R4: Launch plan

**Files:** Create `launch-plan.ts`, `launch-plan.test.ts`. Remove `options.ts`.

- [ ] Tests: credentials and model overrides absent from the env; `--setting-sources ""`; settings carry the compiled deny rules and Tower hooks with `onFailure: "block"`; Executer has `run_command` and no Bash; alias refused; no executor refused with reason.

### Task R5: The CLI driver and its fake

**Files:** Create `cli-driver.ts`, `cli-driver.test.ts`, `server/testing/fake-claude-cli.ts`. Remove `driver.ts`, `hooks.ts`, `command-tool.ts`, `sdk.ts` and their tests; remove the SDK dependency.

- [ ] `runDriverContract('ClaudeCliDriver', …)` on the fake; denial recorded once; Execute exit code; no executor refused; alias refused; model mismatch fails; usage unknown without `modelUsage`; abort signals the process group; untested CLI version refused.

### Task R6: Adapter and live run

- [ ] Adapter uses `ClaudeCliDriver`; launch context reports the CLI on PATH for both paths.
- [ ] `CT_LIVE_CLAUDE=1`: Research → Plan → Implement → Execute on a throwaway repository on the person's login; tokens measured; `.env` write denied and recorded; `npm test` exit 3 recorded; the model in `modelUsage` is the bound Claude model despite this machine's remaps.

### Task R7: Levels, docs, verification

- [ ] Capability rows from the live evidence (file-based hooks: G3 holds only while `onFailure: "block"` is honoured, so it is tied to the tested version); scoping §16 rewritten; `tsc -b`, full `vitest run`, `prettier --check`.

## Self-review notes

- Weaker than SDK callbacks: a hook is a process per call (about 28 ms), and failing closed depends on Claude Code honouring `onFailure: "block"`; a repository cannot disable the hooks because no project settings are loaded. The login is shared with the person's own sessions, so usage counts against their subscription.
- Not in 3b: the binding's own MCP servers, project skills and `CLAUDE.md` (not loaded with no setting sources), checkpoint rewind, a Linux executor.
