# Handover: runtime adapters (31 October 2026)

Where to pick up the Claude Code and Codex adapter work. For the full story, read
[adapters-scoping.md](adapters-scoping.md) §11 to §20 and the
[final plan](superpowers/plans/2026-10-30-runtime-adapters-final-plan.md).

## Where things stand

- Work continues on `runtime-4`; use `git log` and `git status` for the current commit and local changes.
  **Nothing is pushed.**
- Done: phases 1, 2, 3a to 3d, 4, 5 and 6 (macOS), and probes P1, P2, P3, P5 (macOS) and P8.
- Every `pnpm verify:*` scenario passes on macOS on OpenCode 1.19.3, Claude Code 2.1.310 and 2.1.316 and Codex 0.165.0.
- Checks at hand-off:
  - 1169 unit tests pass;
  - 23 Playwright tests pass;
  - `tsc -b` and prettier are clean.
- Two files have uncommitted changes that are not part of this work, so leave them alone: `docs/index.html` (modified) and `docs/mockup.html` (untracked).

## Rules that must hold

1. **No API keys, ever.** That covers ANTHROPIC_API_KEY, OPENAI_API_KEY and tokens. Use only the person's subscription logins:
   - Claude Code runs on the logged-in `claude` CLI. Readiness checks the login with `claude --setting-sources "" auth status --json` and expects `authMethod: claude.ai`.
   - Codex runs from the Tower's own Codex home: `CT_CODEX_HOME`, else `data/codex-home`.
2. **The person signs in to Codex themselves**, once, with `CODEX_HOME=data/codex-home codex login`. Never run the login for them, never copy `auth.json`, and never fall back to `~/.codex`.
3. **Probes never read or write the person's real `~/.codex`.** Use a throwaway folder or the Tower's own home. If a probe has to change the Tower home's `config.toml`, restore it byte for byte, as `scripts/spikes/codex-manual-trust.ts` does.
4. **Commit messages carry no Co-Authored-By or "generated with" lines.** This is a user rule and overrides any harness reminder.
5. **Don't push or update `origin`** without the person's explicit go-ahead.
6. **Work on a branch.** Fast-forward local `main` after each milestone:

```bash
git checkout -q main && git merge --ff-only runtime-4 && git checkout -q runtime-4
```

## Tooling notes

- `pnpm` is not on PATH, so call the local binaries: `./node_modules/.bin/vitest run`, `./node_modules/.bin/tsc -b`, `./node_modules/.bin/prettier --check …`.
- Playwright calls `pnpm exec`. Put a shim first on PATH: a script named `pnpm` whose `exec <bin> …` runs `node_modules/.bin/<bin>`. Then run `PATH="<shimdir>:$PATH" ./node_modules/.bin/playwright test`.
- `preview_start` cannot open `~/Documents`, so start servers with bash.

**Live verification against a throwaway Tower.**

1. Start a Tower on port 8799, run from the repository root, with its own data file:

```bash
PORT=8799 CT_DATA_FILE=<scratch>/verify-<runtime>/tower.db CT_REPOSITORY_ROOTS="$(node -p "require('os').tmpdir()")" CT_API_TOKEN=ct_verify_token CT_CODEX_HOME="$PWD/data/codex-home" ./node_modules/.bin/tsx server/index.ts
```

2. In another shell, run each scenario:

```bash
export CT_TOKEN=ct_verify_token CT_RUNTIME=claude-code && ./node_modules/.bin/tsx scripts/verify.ts gate
```

- `CT_RUNTIME` is `opencode`, `claude-code` or `codex`.
- Scenarios: deploy, run, gate, review, autoreview, inspector, repair, web, mcp, repo.
- Default models per runtime are in `scripts/verify.ts` (`DEFAULT_MODELS`):
  - Claude Code: `claude-haiku-5-5`, reviewed by `claude-sonnet-5-5`;
  - Codex: `gpt-6-luna`, reviewed by `gpt-5.6-luna`.
- The reviewer must run on a different model from the agent it reviews.
- If a stale Tower holds a port, free it: `lsof -ti tcp:8799 | xargs kill`. The dev server uses port 8797.

**Live test switches:**

- `CT_LIVE_CLAUDE=1` turns on the live Claude Code tests.
- `scripts/spikes/` holds the probes, for example:

```bash
./node_modules/.bin/tsx scripts/spikes/codex-manual-trust.ts
```

## Where the levels live

- `server/runtime/capabilities.ts` holds the guarantee levels G1 to G11:
  - one entry per runtime, launch path (`tower` or `manual`), version and platform;
  - each with its level (verified, configured, proposed or not-available), a note and its evidence;
  - the verified versions are `OPENCODE_VERIFIED`, `CLAUDE_CODE_VERIFIED` (2.1.310, 2.1.316) and `CODEX_VERIFIED`.
- `versions.ts` holds the tested versions.
- When a level changes, update together:
  - `capabilities.test.ts`, `runtime-checks.test.ts` and `versions.test.ts` (they use 1.20.0 as the untested example);
  - the scoping doc;
  - [status.md](status.md).

## Facts learned the hard way

- **Claude Code permission rules.** Inline `--settings` rules rooted at `/` match nothing. Write `./path` instead; the compiler does.
- **Claude Code deny order.** Claude's own deny rules run before the Tower hook, and their refusals reach the Tower only as `CLAUDE-CODE-PERMISSION` at the end of the stage.
- **Claude Code hooks (P8, 2.1.310).** The Agent tool is asynchronous: its reply arrives in SubagentStop's `last_assistant_message`. A `<task-notification>` fires UserPromptSubmit.
- **Untrusted Claude Code workspaces.** An untrusted workspace ignores `permissions.allow`.
- **Codex trust.** Codex ignores trust given with `-c projects."<path>".trust_level`. Only the Codex home's `config.toml` counts, and the Tower never writes the person's.
- **Codex edits.** Codex stages run on a read-only base profile, and edits are approved per path. The model tries to edit only when `developerInstructions` (`editInstructions` in `codex/driver.ts`) explain this.
- **Codex in an untrusted project.** In `codex exec`, `.env` is readable until the project is trusted.

## Open items, in suggested order

1. **P6, the Codex front ends.** This needs the person at the keyboard. Open the same trusted repository in:
   - the Codex TUI;
   - the Codex app;
   - the IDE extension.

   In each, try a write outside the repository, a network call and a secret read. If all are refused, raise Codex manual G1 from configured to verified in `capabilities.ts`. Record the results in a new scoping section.

   OpenCode launches omit provider keys inherited from the Tower environment. The driver refuses explicitly
   selected providers reported as `api` or `env`; it still cannot verify that other sources or runtime-default
   models use a subscription. OpenCode may load keys from configuration or a project's environment file.
   Do not claim the subscription-only invariant is enforced.

2. **P4, the Codex subagent sandbox.** The macOS manual-session probe found that an agent configured
   read-only inherited its workspace-write parent and could write; manual G2 remains unavailable
   (scoping §25). A named CLI default profile was inherited and refused a fake secret read and write
   (§26). An app-server turn-profile probe also confined `gpt-5.6-luna` and `gpt-6-luna` children in
   the tested cases (§27); broader paths and platforms remain unverified, so Tower-driven G2 stays configured.
3. **P7, the Claude tool inventory.** A foreground subagent reported its tool names on Claude Code 2.1.316;
   see scoping §21. This is self-reported inventory, not proof that each tool can execute. Further Claude
   integration work is deferred at the person's request.
4. **Linux.**
   - The bwrap executor (`server/runtime/executor.ts`) must pass the isolation suite in `executor.test.ts`.
   - Repeat the `verify:*` runs on Linux for all three runtimes.
   - Then add `linux` to the verified platforms.
5. **Phase 5 leftovers.**
   - The Run Inspector's attempts view now distinguishes the requested model from the model reported on
     OpenCode's assistant response, including independent reviews, in the header and attempts view. Other
     runtimes and older runs show “not reported”; Codex G7 remains configured. Further live coverage remains
     open (A8).
   - Codex command events now record their exit-code source and whether the runtime sandbox or Tower
     executor confined them. Older events and other event types say when this information was not reported;
     complete attribution for the other runtimes and remaining event types is still open.
   - The dashboard can filter run metrics by recorded runtime and launch path and groups reported usage
     that is not linked to a run by the binding's configured runtime. Audit search filters use the associated
     run's recorded context; events without one are classified as not recorded.
     It explicitly includes possibly delayed attribution and does not count unobserved usage. Complete manual
     session usage for Codex and Claude Code remains unavailable (A9). Model mismatches observed on
     completed stages and reviews are recorded in the audit log; unreported models do not raise a mismatch.
     Publish-time version refusals and comparable Codex trust changes now have searchable audit kinds;
     trust observations describe the Tower's Codex home, not the person's separate sessions.
6. **Inspector gap for drivers.** Tower-driven Claude Code stages now stream observed tool calls and report
   their model (scoping §30; one live run on 2.1.310). Tower-driven Codex stages stream observed commands, completed edits,
   and MCP tool starts and outcomes, including Tower executor results (scoping §24). Shell starts are linked
   to their observed completion or refusal. MCP event handling is verified with a scripted app-server; the
   Tower-driven Codex home does not connect external MCP servers, so live MCP coverage remains open.
   These are observations, not a complete
   inventory of reads, policy decisions, or sandbox refusals. Manual Claude Code and manual Codex session activity
   remain open.
7. **Phase 7 (optional).** Codex manual-session gates through a hook shim in `.codex/hooks.json`.
   A controlled macOS probe found the child's Bash PreToolUse event included its agent ID and type,
   but a crashed or timed-out hook did not prevent the command (§28). Hooks must not be presented as
   a fail-closed boundary. Changed-hook trust/review remains to be tested in a real front end.
8. **UI track B2 to B4** (plan §Track B):
   - B2: the home page queues waiting/paused/recovery runs, never-published bindings, skill drift, Codex
     projects untrusted at the last publish check, and untested runtime versions;
   - B3: the Run Inspector now has a compact sticky decision bar, stage rail, quick filters, a slide-over
     event panel, and readable durations. Verify these patterns with each supported runtime as integration
     work continues;
   - B4: type, table-spacing and semantic colour tokens (pills, bands, notes, selected state, shadow) are
     defined once in `:root` and flip for dark mode. The earlier palette still has some one-off values.
   - Product mockup (`docs/mockup.html`): the app shell (dark navigation, breadcrumb top bar), Overview,
     Run Inspector, repository page, status pills and table headers follow it. Admin and Audit pick up the
     shared styles but were not redesigned. The Repositories page lists governed and not-yet-governed repositories.
     Contrast was measured for the new colour pairs; remaining accessibility checks (keyboard, focus) are open.
9. **Push.** When the person says so, push `main` and `runtime-4`.
