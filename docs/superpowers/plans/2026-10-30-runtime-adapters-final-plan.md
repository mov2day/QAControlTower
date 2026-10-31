# Claude Code and Codex adapters, with the UI: final plan

Prepared 30 October 2026. Replaces the phase table in [adapters-scoping.md](../../adapters-scoping.md)
section 14.4. Evidence and background stay in that document (sections 11 to 14).

Each phase gets its own step-by-step implementation plan in this folder when it starts (as phases 1 and 2
did). This document fixes scope, order, acceptance tests, and **what may be claimed when**.

**Status, 31 October 2026:**

| Done | Phases and probes                                                                    |
| ---- | ------------------------------------------------------------------------------------ |
| Yes  | P1, P2, P3, P5 (macOS), P8                                                           |
| Yes  | 3a, 3b, 3c, 3d, 4 (adapters-scoping.md sections 15 to 18)                            |
| No   | P4, P6, P7, P5 on Linux                                                              |
| No   | 5 (runtime UI), 6 (live verification on every path), 7 (optional); UI track B2 to B4 |

## 1. Goal

A binding can name `opencode`, `claude-code` or `codex`. For each one the Tower states, per launch path, what
is enforced, and it backs every "enforced" with a behavioural test that passed on that runtime version and
platform. Two launch paths per runtime:

- **Tower-driven runs:** the Tower starts each stage through the runtime's programmatic interface (Agent SDK
  for Claude Code, `codex app-server` for Codex, `opencode serve` today).
- **Manual sessions:** a person uses the runtime's own CLI, app or IDE in a governed repository, using files
  the Tower wrote (`.opencode/`, `.claude/`, `.codex/`).

## 2. Rules for claims (applies to every phase and to the UI)

A guarantee has exactly one level, per runtime, runtime version, platform and launch path:

| Level             | Meaning                                                                                                                              | May the UI say "enforced"? |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| **Verified**      | A behavioural test (an attempted violation is refused, and the refusal is recorded) passed on this version, platform and launch path | Yes                        |
| **Configured**    | The runtime's own readback shows the setting resolved, but no behavioural test has run here                                          | No: "configured"           |
| **Proposed**      | Designed, not configured or tested                                                                                                   | No                         |
| **Not available** | The runtime cannot do it, or a test showed it does not hold                                                                          | No                         |

Consequences:

1. Configuration readback is never presented as proof of enforcement (review item 2).
2. A behavioural test that has not run on a platform leaves that platform at **Configured** at best.
3. Levels live in data (`RuntimeCapabilities`, phase 3a) with a link to the evidence (probe file or test
   name, date, version, platform), not in prose.
4. Publishing refuses a binding that requires a guarantee whose level on the chosen path is below what the
   binding (or organisation policy) demands.

Guarantees are kept separate, because different mechanisms provide them (review item 4):

| Id  | Guarantee                                                                                     | Typical mechanism                                               |
| --- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| G1  | OS sandbox authority for the whole session (writable roots, network, denied paths)            | Codex sandbox or permission profile; Tower executor             |
| G2  | OS sandbox authority **per stage**                                                            | a separate session or thread per stage with its own sandbox     |
| G3  | Tool-call interception (deny a call before it runs, for the calls the mechanism sees)         | Claude hooks or SDK callbacks; Codex approvals; OpenCode plugin |
| G4  | Coverage of G3 (which tool calls the mechanism does **not** see)                              | stated per runtime, e.g. Codex auto-run safe reads              |
| G5  | Stage order and review gates                                                                  | Tower orchestration; hooks in manual sessions                   |
| G6  | Execute pass/fail from real exit codes of allowlisted commands, run under the stage's sandbox | Tower command runner with a sandboxed executor                  |
| G7  | Independent reviewer on another model, and the model that actually ran                        | separate session; effective-model check                         |
| G8  | Readback: a **publish-time snapshot** of resolved configuration, with its launch context      | `config/read`, `opencode debug agent`, static check             |
| G9  | Session observation: the effective configuration of a **running** session                     | session-start hook or driver; otherwise "not inspectable"       |
| G10 | Untrusted web content quarantine                                                              | readers with no repository authority                            |
| G11 | Correlated trace and usage                                                                    | driver events, hooks                                            |

Hooks can provide G3 and G5. They do not change the OS sandbox, so they never upgrade G2.

## 3. What is already known (evidence to date)

| Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Evidence                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| Claude Code 2.1.310: hook denial (JSON and exit 2), `onFailure: "block"`, subagent identity, `Agent` delegation, `--session-id`, `modelUsage`                                                                                                                                                                                                                                                                                                                                                                                              | live spike, scoping §11 and §14.1                          |
| Claude Code: failing command exit code only as text in `PostToolUseFailure.error`                                                                                                                                                                                                                                                                                                                                                                                                                                                          | live spike, §14.1                                          |
| Claude Code: the person's env and user settings can remap model aliases to another vendor and force one subagent model                                                                                                                                                                                                                                                                                                                                                                                                                     | live spike, §14.1                                          |
| Codex 0.165: repository `.codex/` config and hooks are ignored until the project is trusted; trusted project config overrides user config; hooks need per-hash trust                                                                                                                                                                                                                                                                                                                                                                       | `config/read`, `hooks/list` probe, §14.5                   |
| Codex 0.165: `approval_policy = "untrusted"` is refused in config                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | probe, §14.5                                               |
| Codex 0.165 on macOS, `command/exec` with a sandbox policy and no model: write outside writable roots refused, write under read-only refused, network refused, exit code passed through (7)                                                                                                                                                                                                                                                                                                                                                | probe, §14.6                                               |
| Codex 0.165 on macOS, `command/exec` read-only sandbox **without** a permission profile: `cat .env` **succeeded**                                                                                                                                                                                                                                                                                                                                                                                                                          | probe, §14.6                                               |
| **P1 passed** (Codex 0.165, macOS, `command/exec`, no model): a `[permissions.<id>]` profile with `filesystem` entries `"<path>" = "deny"` (globs such as `<repo>/**/.env` work) refuses the secret through `cat`, `sh`, Node, copy, hard link, absolute symlink and moving the folder, while source stays readable. In a **trusted** project the repository's own `.codex/config.toml` may define the profile and `default_permissions`; untrusted, it is ignored. A caller that passes another sandbox or profile explicitly bypasses it | `scripts/spikes/codex-permission-spike.mjs` (22/22), §14.7 |
| **P5 passed on macOS** (macOS 26.5, no model): a Tower-generated `sandbox-exec` profile refuses denied reads (also via symlink, copy, hard link, Node), writes outside the writable roots, moving a denied folder, DNS and a raw socket (a control shows the same socket works unsandboxed); exit code, output and an exact environment are preserved; a timeout kills the process tree. Linux (`bwrap`) not tried                                                                                                                         | `scripts/spikes/tower-seatbelt-spike.mjs` (19/19), §14.7   |

Nothing else about Codex enforcement has been observed. In particular: approval requests and `decline` with a
model, whether a permission profile also confines a **model turn** (P1 covered `command/exec` only), dynamic
tools, subagent sandboxes, and any front end other than the app-server.

## 4. Phase 0: gating probes

Each probe writes its raw evidence outside the repository, records the result in scoping §14, and where
possible becomes a repeatable script under `scripts/spikes/` or a test. A failed probe changes the plan as
stated in its "if it fails" column; it never becomes an unstated limitation.

| Id    | Probe                                                                                                                                                                                                                                                                                         | Model? | Gates                                  | If it fails                                                                                                                                           |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1 ✅ | Codex permission profile (passed 30 Oct for `command/exec` on macOS; model turns still open under P2): define `[permissions.<id>]` with a `deny` entry for `.env` and a glob for keys; `command/exec` with `permissionProfile` must fail `cat .env` and `cat id_rsa`, still read source files | No     | G1 secrets (Codex), 3c, 3d             | Secret denial on Codex is **Not available**; Codex bindings with readable secrets are refused at publish unless secrets are moved out of the checkout |
| P2    | Codex approvals with a model: `on-request` and `granular`; a write and a non-allowlisted command produce approval requests; `decline` stops them; list every command that ran without a request                                                                                               | Yes    | G3, G4 (Codex), 3c                     | G3 for Codex Tower-driven runs is **Not available**; stages rely on G1/G2 only, and the UI says so                                                    |
| P3    | Codex dynamic tools: register one function; the model calls it; the result reaches the model                                                                                                                                                                                                  | Yes    | 3c Execute                             | Execute on Codex runs **without a model** (section 6, 3c)                                                                                             |
| P4    | Codex subagent sandbox: does `sandbox_mode` in `.codex/agents/<id>.toml` apply to that subagent                                                                                                                                                                                               | Yes    | G2 manual (Codex)                      | G2 for Codex manual sessions stays **Not available**                                                                                                  |
| P5 ◐  | Tower sandboxed executor (macOS passed 30 Oct; Linux open), macOS (`sandbox-exec` profile generated by the Tower) and Linux (`bwrap`): an allowlisted command cannot read a denied file, write outside scope, or reach the network; exit code and output preserved                            | No     | G6 for Claude Code and OpenCode, 3a    | Execute on that platform is **Not available** for Tower-driven Claude Code runs (no unsandboxed fallback)                                             |
| P6    | Codex front ends: the same trusted repository opened in the Codex CLI (TUI), `codex exec`, the Codex app and the IDE extension; in each, attempt a write outside scope, a network call and a secret read                                                                                      | Yes    | G1 manual per front end, 3d acceptance | Each front end that fails, or was not tested, stays **Configured** at best and the UI names it                                                        |
| P7    | Claude tool inventory: scenario 7 with a foreground subagent                                                                                                                                                                                                                                  | Yes    | Claude compiler tool names             | Keep the conservative names; verifier warns                                                                                                           |
| P8 ✅ | Claude Code session observation (passed 31 Oct; adapters-scoping.md §18.1): a `SessionStart` hook reports settings sources, `disableAllHooks`, model overrides                                                                                                                                | Yes    | G9 Claude manual                       | Manual Claude sessions are "not inspectable" for G9                                                                                                   |

Effort: about 3 days in total; P2 to P4, P6 to P8 cost a few cents of model use each. P6 needs the person to
open the app and IDE (a checklist script prints what to try and reads the results back).

## 5. Execute and the command runner (review items 1 and 3)

The Tower command runner exists so that Execute's pass/fail comes from real exit codes of allowlisted
commands, not from the model's account of them. It must be **at least as confined as the stage would be**:

- **Interface.** `SandboxedExecutor.run({argv, cwd, env, sandbox: StageSandbox, timeoutMs, outputCap})`
  returning `{exitCode, stdout, stderr, durationMs, executor, sandboxApplied}`. `StageSandbox` is compiled from
  the binding: writable roots, denied read paths, network on or off.
- **Implementations.**
  - `codex-command-exec`: Codex app-server `command/exec` with the stage's `sandboxPolicy` or
    `permissionProfile` (write, network, exit code and denied paths observed on macOS: P1). The driver always passes the stage's
    own profile and never accepts one from elsewhere, because an explicit sandbox or profile overrides it.
  - `tower-seatbelt` (macOS) and `tower-bwrap` (Linux): the Tower's own sandbox, for Claude Code and OpenCode
    runs. `tower-seatbelt` passed P5 on macOS; `tower-bwrap` is unwritten and untested, so Linux has no
    executor until it passes the same suite.
  - No unsandboxed implementation. On a platform with none, Execute is unavailable and the UI says why.
- **The allowlist is checked first** (shared decision core), then the command runs in the executor. The
  allowlist does not replace the sandbox and the sandbox does not replace the allowlist.
- **Environment.** Only the variables the binding allows; credentials never pass to the executor unless the
  binding grants them for that command.
- **No model-shell fallback for Execute.** If Codex dynamic tools are unavailable (P3 fails), the Codex
  Execute stage runs **without a model**: the Tower runs the binding's allowlisted verification commands
  itself through the executor and the Verifier reads the results. The model's own shell is never the Execute
  path, so commands Codex would auto-run without approval cannot affect Execute's verdict.
- **Isolation contract suite** (`server/runtime/executor-contract.ts`), run against every executor on every
  platform it claims: denied read fails, write outside writable roots fails, network fails when off, exit code
  and output preserved, timeout kills the process tree, environment is exactly what was passed. CI runs it on
  macOS and Linux; an executor that is not run on a platform is not offered there.

## 6. Phases

Prerequisite: merge `run-inspector-phase1` into `main`. One branch per phase; each phase ends with the full
suite green and the scoping document's levels updated from evidence.

### 3a. Shared groundwork (4 to 5 days) — after the merge (P5 passed on macOS; Linux before Linux is offered)

- `RuntimeCapabilities`: per runtime, version range, platform and launch path, a level (section 2) and an
  evidence reference for each of G1 to G11. Served by the API; read by publish checks and the UI.
- `SandboxedExecutor` interface, the two Tower executors, the isolation contract suite (section 5).
- The shared decision core callable in process from a driver: `decide({role, tool, target})`.
- Environment allowlist helper (drops `ANTHROPIC_*` model and base-URL variables, `CLAUDE_CODE_SUBAGENT_MODEL`,
  and anything not listed).
- Version pinning: tested version ranges per runtime; publish and run start refuse an untested version.
- `LaunchContext` record: runtime, version, binary path, platform, launch path, cwd, config home, trust state,
  timestamp. Attached to every readback snapshot and every run.

Acceptance: contract suites pass; OpenCode output byte-identical (golden hashes); a binding that requires G6
on a platform without an executor is refused at publish with a clear reason.

### 3b. Claude Code driver, Tower-driven (5 to 6 days) — after 3a

The person's own `claude` CLI, headless, on their Claude subscription login (decision 1, revised 31 October:
no API keys): `claude -p --output-format stream-json --verbose --include-hook-events`, `--session-id`,
`--setting-sources ""`, `--settings` with the Tower's permission rules and hooks, `--agents` and `--agent` from
the existing compiler, `--model <full id>`, an allowlisted environment that carries no API key or auth token.
Enforcement is file-based: `PreToolUse`, `PostToolUse` and `PostToolUseFailure` command hooks with
`onFailure: "block"` run a Tower hook script that asks the driver (over a per-session local socket) to apply
the decision core. Execute through a Tower stdio MCP server (`--mcp-config`, `--strict-mcp-config`) whose one
tool runs allowlisted commands in the Tower executor (the Executer has no Bash). Usage and the effective model
from the result's `modelUsage`, denials from `permission_denials` and the hooks, changed files from a per-run
git baseline, abort by SIGINT then SIGTERM of the process group, effective-model check against the binding
(full model ids only).

Compared with SDK callbacks, command hooks are a separate process per tool call (about 28 ms, §11 Q5) and
can fail: `onFailure: "block"` makes a crashed or timed-out hook refuse the call, but this rests on Claude
Code honouring that setting (observed on 2.1.310, not on 2.1.114), so G3 depends on the pinned version.

Acceptance: driver contract suite; a live Research → Plan → Implement → Execute run on the person's login
with measured tokens, a denied write recorded as a denial, an Execute failure decided by exit code; this
machine's alias remaps do not change the model that ran.

### 3c. Codex driver, Tower-driven (7 to 9 days) — after 3a, P1, P2 (P3 decides the Execute shape)

`codex app-server` over stdio, one thread per stage, `multi_agent` off, per-turn sandbox policy or permission
profile compiled from the binding (G2), approval requests answered by the decision core (G3, at the level P2
established), Execute through dynamic tools backed by `codex-command-exec`, or model-free Execute if P3 fails
(section 5), usage from `thread/tokenUsage/updated`, changed files from `fileChange` items, protocol types
generated and checked in for the pinned Codex version, a `LaunchContext` per thread.

Acceptance: driver contract suite; the same live run as 3b on a Codex model; G4 (calls the approvals do not
see) listed from P2 and shown in the UI; secret read refused only if P1 passed, otherwise publish refuses
bindings that need it.

### 3d. Codex in-repo files, manual sessions (4 to 5 days) — after 3a and P1

Writes `.codex/config.toml` (model, sandbox mode, writable roots, network, approval policy `on-request`,
permission profile from P1, MCP off unless granted, `multi_agent` off), `.codex/agents/*.toml`, skills, an
`AGENTS.md` section and the signed policy; merges without touching the person's files (manifest as in phase
2). Readback is a **publish-time snapshot** (G8): `config/read` with origins from the repository directory,
stored with its `LaunchContext`, and labelled as such. An untrusted project yields "not enforced: project
not trusted in Codex", never a pass. The Tower never edits `~/.codex/config.toml` without explicit consent.

Session observation (G9) for Codex manual sessions is **not inspectable** until a session-start hook is
trusted (phase 7); the UI says so for each session it learns of.

Acceptance cases (automated where possible, P6 checklist for the app and IDE):

| Case                                                          | Expected                                                                          |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Publish, project untrusted                                    | Files written; readiness "not enforced: project not trusted"; no "enforced" claim |
| Publish, project trusted                                      | Snapshot shows every key from the project layer with origin and hash              |
| Trusted, write outside writable roots (each front end tested) | Refused; front ends not tested stay **Configured**                                |
| Trusted, network call with network off                        | Refused                                                                           |
| Trusted, secret read                                          | Refused if P1 passed; otherwise publish refused for bindings that need it         |
| Person launches with `--sandbox danger-full-access`           | Not preventable without `requirements.toml`; documented and shown as a limit      |
| Republish after the person edited `.codex/config.toml`        | Their edits outside Tower keys survive; Tower keys restored; change recorded      |

### 4. Claude Code manual sessions (5 to 6 days) — after 3b and P8 — done 31 Oct (adapters-scoping.md §18)

Hook shim over the shared core (activates the staged settings from phase 2), `Agent`/`Task` delegation gate,
outbox to the Tower, `/scope` and `/approve` commands, `PostToolUseFailure` exit-code parsing (unknown when
it does not match), `SessionStart` observation (settings sources, `disableAllHooks`, model overrides), a
managed-settings export for administrators.

Acceptance: manual-session tests for order, review, scope and quarantine; a repository with
`disableAllHooks` is flagged; a session with `CLAUDE_CODE_SUBAGENT_MODEL` set is marked "reviewer
independence not guaranteed".

### 5. Runtime UI (6 to 8 days) — after 3b, 3c and 3d — done 31 Oct (adapters-scoping.md §19)

See section 7. Every screen reads levels from `RuntimeCapabilities`; no runtime-specific wording is hard-coded
in components.

### 6. Live verification per runtime and path (3 to 4 days) — after 3d, 4 and 5

`pnpm verify:*` with `CT_RUNTIME=claude-code` and `CT_RUNTIME=codex` for Tower-driven runs; manual-path
scenarios for Claude Code and for Codex in both trusted and untrusted states; the P6 checklist for the Codex
app and IDE. Results update the levels in `RuntimeCapabilities` and `docs/status.md`. A guarantee without a
passing run here stays below **Verified**.

### 7. Codex manual-session gates (optional, about 1 week) — after P4 and a hooks probe

Hook shim in `.codex/hooks.json`: stage order and gates (G5), interception (G3) for the calls hooks see,
session observation (G9). It does **not** change the sandbox, so G2 for Codex manual sessions stays at
whatever P4 established, normally **Not available**. Needs a probe first: does `preToolUse` input name the
subagent, what happens when a hook crashes or times out, and does a hook update require trusting it again.

### Dependencies and effort

| Phase                  | Depends on                     | Effort         |
| ---------------------- | ------------------------------ | -------------- |
| P2–P4, P6–P8, P5 Linux | merge                          | about 2.5 days |
| 3a                     | merge, P5 (macOS done)         | 4–5 days       |
| 3b                     | 3a                             | 5–6 days       |
| 3c                     | 3a, P1, P2, P3                 | 7–9 days       |
| 3d                     | 3a, P1                         | 4–5 days       |
| 4                      | 3b, P8                         | 5–6 days       |
| 5                      | 3b, 3c, 3d (UI track B1 helps) | 6–8 days       |
| 6                      | 3d, 4, 5                       | 3–4 days       |
| 7                      | P4, hooks probe                | ~1 week        |

One developer, sequential: about 9 to 11 weeks to phase 6. With 3b, 3c and 3d in parallel after 3a: about 6
to 7 weeks. Judgement, not measurement.

## 7. UI plan

Two tracks. **Track A** is what the runtimes need. **Track B** is the general redesign from the 30 October
review; B1 should land before Track A's screens so they are built once, in the new layout.

### Track B: layout and navigation (can start now, in parallel with phase 0 and 3a)

| Id  | Change                                                                                                                                                                                                                                                                                                                                                  | Effort   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| B1  | App shell: narrow left nav (Repositories, Runs, Audit, Admin), activity feed as a drawer, main area full width; repository page header with status and one primary action; Agents tab as a list on the left and a sectioned editor on the right; skills as compact rows with expandable descriptions; immediate feedback when a click creates something | 4–5 days |
| B2  | Home as a "needs a person" queue: runs at a gate or on hold, skill drift, never-published repositories, untrusted Codex projects, untested runtime versions; metrics only once there is data                                                                                                                                                            | 2–3 days |
| B3  | Run Inspector layout: sticky decision bar, stage rail, timeline full width, filters collapsed to search plus chips, event details in a slide-over, readable durations                                                                                                                                                                                   | 3–4 days |
| B4  | Design tokens: type scale, monospace for ids and hashes, status colour only where it means something, dense table style                                                                                                                                                                                                                                 | 2 days   |

### Track A: runtime screens (phase 5, after 3b, 3c, 3d)

| Id  | Screen                                                            | What it shows and does                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A1  | **Govern a repository** (replaces the silent click-to-create)     | Choose the runtime: OpenCode, Claude Code, Codex. For each: installed version and whether it is tested, sign-in or login state, the two launch paths with a short summary of their levels. Nothing is created until the person confirms                                                                                                                                                          |
| A2  | **Guarantees panel** on the repository page                       | Rows G1 to G11, columns Tower-driven and Manual; each cell a level badge (Verified, Configured, Proposed, Not available) with the evidence on hover (test or probe, date, version, platform). Limits written as sentences under the table ("Codex: commands it treats as safe reads run without asking", "a person can launch Codex with full access unless an administrator sets requirements") |
| A3  | **Readiness strip** per runtime                                   | New lamps: runtime version tested; sandbox executor available on this machine (Execute); Claude login present (Tower-driven); the Tower's own Codex home signed in, with the exact `codex login` command when it is not (Tower-driven); Codex project trusted; Codex hooks trusted (phase 7); session observation available. Each lamp says what to do next                                      |
| A4  | **Codex trust card**                                              | Explains why trust is needed, shows the exact entry and the command or app step, a "check again" button that reruns readback; offers to write the entry only with explicit consent, and records that consent in the audit log                                                                                                                                                                    |
| A5  | **Effective configuration** (replaces "Checked against OpenCode") | Runtime-neutral title; a publish-time snapshot labelled with its launch context and time; per key, value and origin (project, user, flags, managed); a separate "Sessions" list showing, for each observed session, whether its configuration was observed or not inspectable                                                                                                                    |
| A6  | **Publish dialog**                                                | Files to be written or merged (`.codex/`, `.claude/`, `.opencode/`), which of the person's own entries are kept, guarantees that drop below what the binding requires, and refusal with reasons                                                                                                                                                                                                  |
| A7  | **Agents tab, per runtime**                                       | Model picker limited to the runtime's models, full ids only (aliases rejected, with the reason); per-agent controls that the runtime cannot honour shown disabled with why (for example per-stage sandbox in a Codex manual session)                                                                                                                                                             |
| A8  | **Run Inspector, per runtime**                                    | Header: runtime, version, launch path, launch context. Each event: what enforced it (OS sandbox, Tower approval, hook, Tower executor, observed only). Execute: exit-code source (runtime, Tower executor, parsed text, unknown). Effective model per stage and review, with a warning when it differs from the binding                                                                          |
| A9  | **Dashboard and audit**                                           | Filter by runtime and launch path; manual-session usage per runtime; audit kinds for trust changes, version refusals and model mismatches                                                                                                                                                                                                                                                        |

Copy rules for Track A: "enforced" only for **Verified**; "configured" for **Configured**; never "full" or
"guaranteed" for readback; every limit written as what can happen, not as a disclaimer.

UI acceptance: Playwright covers a binding per runtime (A1, A2, A6), an untrusted Codex project (A3, A4), a
model mismatch (A8), and a guarantee shown as Configured until its verification passes. Accessibility check
(contrast, keyboard, focus) on every new screen.

## 8. Decisions needed

1. **Decided (31 October, revised):** Tower-driven Claude Code runs use the person's Claude subscription
   login through the `claude` CLI; no API keys.
2. Build 3b, 3c and 3d in parallel after 3a (recommended), or one after another?
3. Pin one Codex version per Tower release and refuse untested versions (recommended), or follow the latest?
4. Codex trust: show it as a step for the person (recommended), or also offer to write the trust entry with
   explicit consent?
5. Which platforms to support for the Tower executor in the first release: macOS and Linux (recommended), or
   macOS only? Windows gets no Execute until an executor exists.
6. Track B1 before Track A (recommended), or ship runtime screens in the current layout first?

Decided 31 October 2026: no API keys anywhere, only the person's existing subscriptions. For Codex, Tower-driven
runs use the Tower's own Codex home, which the person signs in to once with `codex login` (ChatGPT); the Tower
never copies credentials and never falls back to `~/.codex`. Details in
[the 3c plan](2026-10-30-phase-3c-codex-driver.md).
