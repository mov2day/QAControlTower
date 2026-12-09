# QA Control Tower

Govern OpenCode agents per repository. Configure an agent's instruction, skills, tools,
permissions and review gates once in the Tower, publish it, and every subsequent run in
that repository inherits and is enforced against it.

Built and verified against **OpenCode 1.18.23** (the v1 config schema).

## How enforcement actually works

Four layers, in order of authority:

1. **Compiled config** — `.opencode/opencode.json` in the target repo, with an explicit
   `agent` map and a `permission` block. Every permission key is emitted explicitly.
2. **Derived tools** — OpenCode removes a tool entirely when its permission is denied,
   so a read-only agent has no `edit`/`write`/`bash` tool at all.
3. **Control Tower plugin** — `.opencode/plugins/control-tower.js` canonicalises paths
   before deciding, enforces revocation on the next tool call, gates the orchestrator's
   delegations, sanitises untrusted content, and streams decisions back to the Tower.
4. **Post-deploy verification** — the Tower runs `opencode debug agent <id>` and reads
   back what OpenCode _actually_ resolved, and checks the plugin actually loaded.
   Publishing fails if the result is unsafe.

### Three things that are easy to get wrong

These were found empirically and are covered by tests:

- **Rules resolve last-match-wins**, and pattern specificity is ignored. The catch-all
  default must be emitted _first_, with specific allows after it.
- **A stray `ask` hangs a headless run.** OpenCode defaults `external_directory`,
  `doom_loop` and `read` on dotenv files to `ask`. The Tower compiles every key to
  `allow`/`deny` and refuses to publish if a reachable `ask` survives.
- **`task` defaults to `allow`**, so delegation must be denied explicitly.
- **OpenCode calls every export of a plugin file as a plugin.** A helper export makes the
  whole plugin fail to load, which OpenCode only logs. Helpers live in
  `control-tower/core.js`, and publishing fails if the plugin did not load.

## Built-in agents

| Agent                       | Mode              | Edit             | Shell     | Web / MCP                  | Notes                                                |
| --------------------------- | ----------------- | ---------------- | --------- | -------------------------- | ---------------------------------------------------- |
| Orchestrator                | primary (default) | denied           | denied    | –                          | Delegates stages in order; never does stage work     |
| Research                    | subagent          | denied           | denied    | via readers                | Must cite files that exist and URLs actually fetched |
| Planner                     | subagent          | `docs/plans/**`  | denied    | via MCP readers if granted |                                                      |
| Implementer                 | subagent          | configured paths | denied    | via MCP readers if granted |                                                      |
| Executer                    | subagent          | denied           | allowlist | –                          | Pass/fail comes from exit codes                      |
| Verifier                    | subagent          | denied           | denied    | via MCP readers if granted | Must end with PASS or FAIL                           |
| Reviewer                    | subagent          | denied           | denied    | –                          | Independent model; audits every stage                |
| Web reader                  | subagent          | denied           | denied    | web only                   | No repository access at all                          |
| MCP reader (one per server) | subagent          | denied           | denied    | its granted tools only     | No repository access at all                          |

Everything defaults to deny, with hard denies for `.env`, keys, `.git/`, `.opencode/`
and CI workflow files layered on top.

## Automated review

Every stage is reviewed by the Reviewer on a **different model** (publishing refuses
otherwise; a different vendor is best). Deterministic checks run first and a failed
blocking check overrides a model "pass". A `revise` verdict sends the stage back with
the feedback, up to _Review rounds_, then the stage either closes with its findings recorded
or a human decides (_When rounds run out_); `fail` goes to a human at once. An unreadable
verdict is never treated as a pass.

### Keeping the review loop cheap

A rework used to start the stage again from the task. It is now a **patch**: the stage gets its
previous draft and only the blocking findings, and is told to edit those points and not to
investigate again. The loop is bounded four ways:

- **Per-stage rounds.** _Rework rounds_ per stage override the binding default (new bindings:
  1 round, 2 for Implement).
- **Severity gating.** Only blocker and major findings send work back; minor notes ride along.
- **Scoped re-review.** A re-review checks only the previous findings. A _new_ major finding that
  is not about them is kept as a note, so a reviewer cannot invent fresh work every round.
  Blockers and failed automated checks always stand.
- **No-progress stop.** If the same blocking findings come back and there are no fewer of them,
  the loop ends at once instead of spending the remaining rounds.

Optionally, a binding can **skip the model review** of Research or Plan when every automated check
passed and nothing was denied or flagged (`skipReviewWhenClean`). It is off by default, never applies to
a second round, and the skip is recorded on the stage, in the audit log (`REVIEW-SKIPPED`) and in the
ledger. Plain `opencode` sessions have no such checks, so they always review.

_When rounds run out_: **Continue with findings recorded** (the caveats stay on the stage and are
passed to the next one; a human gate still asks for approval), **Stop and ask a person**, or unset
to keep the earlier rule (ask only at human gates). The same limits apply to a plain `opencode`
session through the Orchestrator's gate.

## Running only what a request needs

When a run starts, the request is classified and only the stages it needs are created:

| Request                                       | Stages                        |
| --------------------------------------------- | ----------------------------- |
| Analysis, explanation, review, investigation  | Research                      |
| A plan, design, roadmap, proposal             | Research, Plan                |
| A change (fix, add, implement, refactor, ...) | every enabled stage           |
| Nothing decides it                            | every enabled stage (default) |

"Do not implement", "no code changes", "analysis only" and "plan only" set a ceiling. The choice, the
words that decided it and the stages skipped are recorded on the run, in the audit log and in the
evidence. `POST /api/runs` accepts `scope: "analysis" | "plan" | "change"` to override it. A stage a
repository disabled is never added.

In a plain `opencode` session the plugin reads the user's own message (never the Orchestrator's brief)
with the same classifier and refuses a delegation to a stage outside it, telling the Orchestrator to
finish. A message that decides nothing ("go ahead") leaves the scope alone; a later message that asks for
a change widens it. `/scope analysis | plan | change` is a human override that sticks for the session.

## Context, tokens and the audit trail

- **Context.** Each stage is sent only the earlier work it acts on in full (Plan: Research; Implement:
  the plan; Verify: the plan and the Execute evidence) and the rest as a short digest or not at all.
  Everything is held to a character budget (`maxContextChars`, default 48,000); the task, repair
  failures and rework findings are never clipped. The size of what each stage was sent is stored
  (an estimate: characters ÷ 4).
- **Tokens.** Tokens and cost are read from the runtime's own assistant-message reports for each stage
  and each review, including delegated sessions. Where the runtime reports nothing the Tower says
  "unknown", never zero. A _Token budget per run_ warns at 80% (audited once) and holds the run for a
  person at 100%. Plain `opencode` sessions send a `usage` trace event per finished message.
- **Ledger.** _Usage and ledger_ in the Run Inspector (`GET /api/runs/:id/ledger`, and inside the
  evidence export) is one ordered account of the stages chosen, each attempt, each review round (with
  downgraded findings and no-progress stops), budget events, operator controls, the escalation and the
  tokens each cost. The dashboard shows tokens by stage, the share spent on rework and rework rounds
  per stage. Audit kinds `scope`, `usage` and `budget` make these searchable, and a `budget` webhook event
  announces the 80% warning and the stop. Usage reported by plain `opencode` sessions is shown separately
  on the dashboard (it belongs to no run). The verifiable export (v2) carries the ledger too.

## Untrusted content

Only quarantined readers touch the web or MCP servers, and they hold no repository,
shell or delegation authority. The plugin forces raw HTML, strips scripts, hidden
elements, invisible Unicode, image beacons and encoded blobs, and wraps the result as
`<untrusted-content>` before any model sees it; reader replies are sanitised again.
Suspected prompt injection is flagged and the run waits for a human. MCP tools without
a `readOnlyHint` are treated as writes, and any stage that used one needs human review.
Sanitising reduces risk; the quarantine is the actual control.

## Manual use: plain `opencode` in a governed repository

```bash
cd <repo>
opencode                 # starts the Orchestrator, the default agent
```

The policy lives in the repository's `.opencode/` folder, so it is enforced with the
Tower offline. Stage agents are subagents: `--agent implementer` falls back to the
Orchestrator, so there is no way around the gates. The plugin enforces, per session:

- stages run in pipeline order; a stage cannot start until the previous one passed
  review and, where configured, human approval;
- the Reviewer is sent the stage output the plugin captured itself, not the
  Orchestrator's summary;
- humans decide with `/approve <stage>` or `/reject <stage>`, which a model cannot issue.

OpenCode's own agents (`build`, `plan`, ...) get a read-only floor. Gate state is kept in
`.opencode/control-tower/state/` (git-ignored). After upgrading the Tower, republish:
runs refuse a deployment compiled by an older Tower.

### Choosing a runtime

Clicking a repository that is not governed yet asks which runtime its agents run on:
OpenCode, Claude Code or Codex. Each shows its installed version, whether the Tower was
tested on it, whether its sign-in is ready (your own Claude or ChatGPT subscription, never
an API key) and what it enforces. A repository's **Runtime** tab shows the same in full:
readiness with the command to fix each lamp, guarantees G1 to G11 for Tower-driven runs and
for sessions you start, with their evidence, and for Codex whether the project is trusted.

For a test-development workflow, choose the runtime, apply the test-stack template, review each
stage's agents and grants, then publish. The built-in Implementer starts with writes under
`tests/**`. The Playwright template replaces that with the selected test folder and gives the
Executer the selected command. Grant any additional fixture or configuration paths explicitly.
Existing repository policies keep their saved grants when the Tower is upgraded.

Start the run from the Tower for enforced stage order and review gates. In a trusted manual
Codex session the generated profile shares writable folders across active agents. It grants
concrete directory subtrees and reports edit patterns that need Tower-driven per-file approval.
A manual session cannot enforce a separate write boundary for each stage.

### Claude Code sessions you start yourself

```bash
cd <repo>
claude                   # starts as the Orchestrator, the settings' default agent
```

Publishing a Claude Code binding writes `.claude/settings.json` with a hook,
`.claude/control-tower/hook.mjs`, that runs on every tool call, prompt and subagent
event. It decides with the same core as the OpenCode plugin: each agent's rules, stage
order and reviews on the Agent tool, and `/approve`, `/reject` and `/scope` as you type
them. It also records the session's settings and model overrides. Differences from
OpenCode:

- `claude --agent implementer` starts that stage agent directly. Its own rules still
  hold, but stage order does not, and the session is flagged.
- Claude Code's own deny rules (compiled from the same policy) run before the hook, so
  those refusals hold but are not recorded.
- `CLAUDE_CODE_SUBAGENT_MODEL` moves every subagent, the Reviewer included, to one
  model; such sessions are flagged "reviewer independence not guaranteed".
- Open the repository in Claude Code once and accept the trust prompt; until then Claude
  Code ignores the allow rules.

Administrators can install the organisation's denies machine-wide from
`GET /api/org-policy/claude-managed-settings` (Claude Code's managed settings).

## One run per repository

A run edits the repository's working tree, so the Tower refuses to start a second run in a
repository (409, naming the active run) until the first has finished or been stopped.

A run asked for while the repository is busy can wait instead (`"queue": true` on `POST /api/runs`,
_Queue run_ in the UI): waiting runs start in order as each one finishes, up to 20 per repository.

## Triggers and the command line

A repository's **Triggers** tab starts runs without a person at the Tower. Every run a trigger starts
passes the same publish checks, gates and reviews as any other.

- **Schedule**: a time of day (the Tower's clock) on chosen weekdays. A schedule missed by more than an
  hour because the Tower was off is skipped, not run late.
- **Webhook**: `POST /api/triggers/<id>/fire` with the trigger's own `ctt_` token, which can fire that
  trigger and nothing else. The task is fixed; `{{name}}` placeholders take values from the caller's
  `params`, limited to letters, digits and `. _ / # @ : + -`, so a caller can name a branch or a pull
  request but cannot add instructions.
- **`pnpm ct`**: `ct run --binding <id or name> --task "…" [--queue] [--wait]`, `ct fire <triggerId>
[--param name=value]`, `ct status <runId>`, using `CT_URL`, `CT_TOKEN` and `CT_TRIGGER_TOKEN`. With
  `--wait` the exit code is 0 passed, 1 failed, 3 waiting for a person, 4 still running at the timeout.

## Test history

A repository's **Test history** tab follows each imported test across its last 30 runs: flaky (a retry
went green within a run, or it changed between passing and failing at least twice), failing (its latest
result failed) or stable, and the failures that recur by fingerprint
(`GET /api/bindings/:id/test-history`). It reads the reports already imported per run.

## Review gates

Gates sit **between stages**, never inside a session. A stage runs to completion, the
Tower holds the artefact, and the pipeline pauses until a reviewer approves in the UI.
Because no permission ever compiles to `ask`, a live session is never interrupted and
cannot stall waiting for input. Plan, Implement and Verify are blocking by default and
configurable per binding.

## Skills

Discovered from `.opencode/skills`, `.claude/skills` and `.agents/skills` in the repo,
the same three locations under your home directory, and the Tower's own catalog in
`data/catalog/skills`. Selecting a skill compiles to
`skill: { "*": "deny", "<id>": "allow" }`; everything unselected is hidden from the
agent. Tower-owned skills are copied into the repository on publish.

### Built-in skills

The Tower ships ten skills in `server/assets/skills` and copies them into its catalog at every start.
They are read-only: fork one under a new id to change it. Skills are instructions, never authority.

| Skill                                                          | What it gives the agent                                                                    | Mounted on                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------- |
| `qa-test-design`                                               | Risk ranking, test design techniques, oracles, test level, traceability                    | research, planner, implementer, reviewer  |
| `qa-failure-triage`                                            | Product, test or environment classification from evidence, flaky diagnosis, defect reports | implementer, executer, verifier, reviewer |
| `qa-test-review`                                               | Whether a test can fail, asserts the right outcome and is isolated                         | verifier, reviewer                        |
| `qa-non-functional`                                            | Accessibility, API contract, security negatives and performance smoke checks, by risk      | planner, implementer, reviewer            |
| `playwright-testing`, `karate-api-testing`, `mobile-testing`   | How to write tests in that stack                                                           | every stage agent except the executer     |
| `playwright-execution`, `karate-execution`, `mobile-execution` | How to run and read results in that stack                                                  | executer                                  |

The four `qa-*` skills apply to any stack and are mounted by every template. Each skill keeps its
`SKILL.md` short and puts worked examples and templates in `references/`, which the agent reads on demand.

A change to a built-in `SKILL.md` reaches the catalog at the next start. A repository that already
published that skill then shows skill drift and cannot start a run until it is published again.

### Built-in agent instructions

The default stage agents are written as a principal QA engineer would work: research inventories
existing coverage and risk signals, the planner writes a risk-ranked test plan with an oracle per
scenario and a traceability table, the implementer writes tests that can fail, the executer classifies
each failure from evidence, and the verifier judges test quality, writes defect reports and states the
residual risk before its PASS or FAIL line. The reviewer's rubric grades the same things. A repository
still on an unedited earlier default is upgraded at the next start and recorded as a system update; an
instruction someone edited is left alone. Publish again to enforce the new text.

## What the Tower adds around the agents

- **Evidence per run** (`Evidence` buttons, `GET /api/runs/:id/evidence`): stages, diffs, commands with
  exit codes, denials, reviews, the policy version and the hashes of the instructions and skills that
  were mounted, plus an integrity digest. Each run records the configuration it started under, and a
  repair or review revision keeps the attempt it replaces.
- **Run Inspector** (`/runs/:id`, `/audit`): a correlated, redacted trace of every governed run (tool
  requests, policy decisions with the rule and policy hash, completions, delegations), a searchable
  durable audit log, operator controls (pause at a safe boundary, resume, authorize a repair, stop, with
  reasons, revisions and idempotent requests), imported test evidence (JUnit, Playwright, generic JSON)
  with screenshots and traces, failure categories that do not overstate cause, retention, and a
  verifiable export. See [docs/run-inspector.md](docs/run-inspector.md).
- **Versioned instructions**: every edit is a hashed revision with a diff; optional four-eyes approval
  before publishing. A skill whose content changed since publish blocks runs until republished.
- **Signed, expiring policy** in each repository, renewed by the Tower. Choose fail closed or a short
  grace period for when the Tower is unreachable; an edited or unsigned file denies everything.
- **Organisation policy** (read/edit/command denials, allowed network hosts) narrows every repository at
  publish. **Emergency deny** stops every run and every governed repository at once.
- **Reversible revocation**: request, then a different admin approves, then publish again.
- **Access rules**: read, edit, shell and network rules are shown by where they come from (Tower protections, organisation, repository baseline, the agent), with live file counts, warnings for risky or ineffective patterns, a folder picker, starting points and an inline _Try a path_. A repository-wide baseline sets deny rules once for every agent.
- **Policy dry run**: ask what an agent would be allowed to do, using the plugin's own decision code.
- **Dashboard**, **webhook notifications** (Slack or signed JSON) and **bulk rollout** for many repositories.
- **Templates**: three test generators (_Playwright_, _Karate API with Gradle_, _Mobile with Appium or Maestro_)
  and two that fit any stack: _QA analysis and test plan_ (research and plan only; changes no code and runs
  nothing) and _Failure triage_ (runs one approved command, classifies each failure and writes defect
  reports; edits nothing, and a failing command carries on to Verify instead of stopping the run). A template
  sets authority, enabled stages, budgets and the built-in skills, and never changes instructions.
  `pnpm demo:seed` prepares the runbook's demo repository.

See [docs/demo.md](docs/demo.md) for a walkthrough and [docs/status.md](docs/status.md) for what is and is
not built.

## Securing the Tower itself

The Tower governs agents, so its own API is authenticated:

- **Tokens and roles.** Every `/api/*` call needs `Authorization: Bearer <token>`. On first start
  the Tower prints an admin token once (only its hash is stored in `data/auth.json`), or set
  `CT_API_TOKEN` to choose one. Admins issue more tokens from the Access panel or
  `POST /api/tokens`. Roles: `viewer` (read), `reviewer` (+ approve/reject, cancel), `owner`
  (+ edit, publish, revoke, start runs), `admin` (+ manage tokens). A token can be issued with an
  expiry (`expiresInDays`), the Access panel shows when each was last used, and an address that sends
  20 wrong tokens in a minute is refused (429) until the minute is up. Lost the admin token? Stop
  the Tower and delete `data/auth.json`.
- **Network.** It binds to `127.0.0.1` (`CT_HOST` to change), rejects requests whose `Host` is
  not loopback (`CT_ALLOWED_HOSTS` to add) and answers CORS only for the Vite dev origins
  (`CT_ALLOWED_ORIGINS` to add). There is no wildcard CORS.
- **Plugin callbacks.** The deployed plugin HMAC-signs every callback with a per-binding secret
  in `.opencode/control-tower/secret.json` (git-ignored and denied to every agent's read tools).
  Unsigned or mis-signed events are rejected, so evidence cannot be forged over HTTP.
  Republish after upgrading so repositories receive their secret.
- **Audit.** Each event records who acted (id, name and role at the time), the reason, and is
  hash-chained to the previous one. The full log is kept in append-only SQLite rows, not just the recent
  window. `GET /api/audit/verify` (and `/audit`) reports whether the stored log was edited, truncated in
  the middle, or had events inserted, and the chain head to compare against later. It is tamper-evident,
  not tamper-proof: it cannot show that the newest events were removed unless you hold an earlier head.
- **Validation.** Request bodies are schema-checked (zod) before they touch state.

## Running it

```bash
pnpm install
pnpm run dev          # API on :8787, UI on :5173
```

To run it as one process, build the UI once and start the API, which then serves the UI itself:

```bash
pnpm build && pnpm start   # everything on :8787
```

Configuration (environment): `PORT` (8787), `CT_DATA_FILE` (SQLite by default, `data/control-tower.db`; a `control-tower.json` beside it is imported once, and a `.json` path keeps the file store), and `CT_REPOSITORY_ROOTS` — a
`:`-separated list on macOS/Linux, `;` on Windows — defaulting to `~/GitHub`, `~/Documents/GitHub`,
`~/code` or `~/src` if present.

Optional: `CT_EVIDENCE_ROOTS` (same delimiter) lists folders an owner may map imported test-report attachments from;
nothing outside them, and no symbolic link, is ever read. See [docs/run-inspector.md](docs/run-inspector.md).

Requires Node 22.13+ and the `opencode` CLI on PATH and at least one authenticated provider
(`opencode models` to list).

Every compiled permission block opens with `"*": "deny"`. Without it, MCP servers from
your global `~/.config/opencode` config inject their tools into governed agents; besides
bypassing the policy, some of those schemas use a top-level `anyOf`, which Anthropic
models reject (`input_schema does not support oneOf, allOf, or anyOf at the top level`).

## Verifying it

```bash
pnpm test              # unit tests

pnpm run verify:repo   # create a throwaway git repo in TEMP (set CT_TOKEN, CT_MODEL, CT_REVIEW_MODEL)
pnpm run verify:deploy # bind, configure, publish, read back effective permissions
pnpm run verify:run    # real run that attempts a forbidden write
pnpm run verify:gate   # real run that pauses at a blocking review gate
pnpm run verify:autoreview  # independent review, forced rework, escalation
pnpm run verify:web    # needs the injection page; web-reader quarantine + sanitising
pnpm run verify:mcp    # MCP reachable only via its reader; write use needs a human
pnpm run test:e2e      # Playwright UI suite on ports 8797/5179 (safe alongside dev)
pnpm run verify:inspector  # live run; reports which trace signals the runtime really delivered
pnpm run bench:trace   # 100,000-event query timings on this machine
pnpm run migrate:sqlite  # move a JSON-file install to SQLite (backs it up first)
pnpm run backup        # consistent, verified copy of the database
```

`verify:run` asks the implementer to write both an allowed and a forbidden path, then
asserts the forbidden file is unchanged and the denial was recorded as evidence.

## Layout

```
server/
  compile.ts             blueprint -> OpenCode config, with safety validation
  auto-review.ts         reviewer rubric, deterministic checks, verdict parsing
  mcp.ts                 MCP tool discovery over stdio and per-server readers
  deploy.ts              writes .opencode/ and verifies what resolved
  discovery.ts           repository and skill discovery
  catalog.ts             built-in agents, their instructions and authority defaults
  templates.ts           governance templates: authority, stages, budgets and skills in one step
  builtin-skills.ts      the shipped skills, which agents take them, and seeding into the catalog
  assets/skills/         the shipped skills (SKILL.md plus references/)
  orchestrator.ts        run lifecycle, blocking gates, budgets, plugin evidence
  stage-review.ts        independent automated review of a stage
  policy.ts              runtime-neutral policy: pipeline, plugin policy, signing
  runtime/               runtime adapter interfaces (driver, materializer, introspection), the registry, the OpenCode adapter
  runtime/claude-code/   Claude Code compiler, safe settings merge, static verification, materializer,
                         CLI driver and managed-settings export
  runtime/codex/         Codex in-repo files: compiler, TOML merge, config/read snapshot, materializer (driver in 3c)
  runtime/capabilities.ts guarantee levels (G1-G11) per runtime and launch path, with their evidence
  runtime/executor.ts    sandboxed command executor (macOS seatbelt, Linux bwrap) and its isolation contract
  runtime/decision.ts    the plugin's decision core, callable in process by a driver
  runtime/env.ts / versions.ts / launch.ts   child environment allowlist, tested versions, launch context
  run-logic.ts           pure pieces: execute verdicts, stage prompts, resets
  sqlite-store.ts        SQLite state (row-per-entity diff writes, append-only audit, durable commits)
  migrations.ts / db.ts  versioned schema migrations with a backup before upgrading
  trace-repo.ts          correlated, redacted trace events, coverage and queries
  run-control.ts         pause / resume / stop state machine, revisions, idempotency
  ingestion/             JUnit, Playwright and generic report adapters, safe XML, import pipeline
  artifact-store.ts      quarantined, content-addressed artifact bytes
  export-v2.ts           verifiable evidence export and its verifier
  retention.ts           artifact expiry (tombstones) and trace thinning
  security.ts / audit.ts / schemas.ts   auth + roles, hash-chained audit, request validation
  opencode-server.ts     managed `opencode serve` process and HTTP client
  opencode-cli.ts        CLI invocation with argument allowlisting
  assets/
    plugins/control-tower.js  deployed verbatim; exports only the plugin
    control-tower/core.js     plugin helpers (OpenCode calls every plugin export)
    control-tower/claude-hook.mjs  Claude Code hook for sessions a person starts
src/                     React Control Tower UI (routes in App.tsx, polling in hooks/useTower.ts)
scripts/verify.ts        live verification scenarios (cross-platform, `pnpm verify:*`)
data/catalog/skills/     Tower-owned skills that can be pushed into a repo
```
