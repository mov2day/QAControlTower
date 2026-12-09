# Run Inspector: runtime signal inventory (Phase 0)

Source of truth for what the Tower can and cannot observe. Derived from source inspection of
`server/assets/plugins/control-tower.js`, `server/opencode-server.ts` and the OpenCode REST message
shape the Tower already consumes (OpenCode 1.19.3 is installed on the development machine).

**Live verification status: run on 21 October 2026** against OpenCode 1.19.3 with a real provider
(`pnpm verify:inspector`, OpenAI `gpt-5.6-luna` for the work and `gpt-6-luna` for the reviewer; several other
listed models were rejected by the account, which is a provider matter and not a Tower one). One governed
Implement then Execute run produced 39 trace events with no sequence gaps. Rows marked _Observed live_
were seen in that run; rows still marked _needs live check_ were **not** exercised by it and remain
unverified. Everything else is exercised by the unit and API tests with a scripted OpenCode
(`server/orchestrator.run.test.ts`, `server/testing/fake-producer.ts`).

| Signal                       | Source                                                          | Status                                                                                                   | Fallback when absent                                                                                        |
| ---------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Tool requested (before-hook) | plugin `tool.execute.before` (`sessionID`, `tool`, `callID`)    | **Observed live**                                                                                        | None needed; absence of the event is a capture gap.                                                         |
| Policy decision + rule       | `evaluateToolCall` in plugin; `deny()` posts to the Tower       | **Observed live** (allow and deny, with the policy hash)                                                 | Denials also appear in the transcript as failed tool calls (`OPENCODE-PERMISSION`).                         |
| Tool completed (after-hook)  | plugin `tool.execute.after` (`callID`, `args`, `output`)        | **Observed live** (not fired for a call that errored, see below)                                         | Missing completion stays **incomplete**; never inferred as success.                                         |
| Command exit code            | REST transcript `part.state.metadata.exit` (`commandsRun`)      | **Observed live** (`npm test` → 0, from both the transcript and the after-hook's `output.metadata.exit`) | The after-hook's `output.metadata.exit` was also present live; where neither reports one, `null` = unknown. |
| Session creation + ancestry  | plugin `event` → `session.created` (`info.id`, `info.parentID`) | Observed in code                                                                                         | Tower-created sessions are linked at creation; manual sessions stay unresolved.                             |
| Delegation (task tool)       | `tool.execute.before/after` with `tool === 'task'`              | Observed in code                                                                                         | Child session id is **needs live check**; link by `parentID` ancestry instead.                              |
| Agent owning a session       | `chat.message` hook, else Tower `/api/plugin/session/:id`       | Observed in code                                                                                         | Unknown agent is held to the read-only floor policy.                                                        |
| Session error                | plugin `event` → `session.error`                                | Observed in code                                                                                         | Tower records a stage failure from the prompt call rejecting.                                               |
| Abort acknowledgement        | REST `abort` returns a boolean                                  | Observed in code                                                                                         | Boolean means the runtime accepted the request, **not** that a child process died.                          |
| Plugin restart behaviour     | Pipeline state persisted under `.opencode/control-tower/state`  | Observed in code                                                                                         | Outbox (Phase 2) persists producer sequence in the same state directory.                                    |
| Token/cost usage             | Not reported through the paths the Tower uses                   | Unsupported                                                                                              | Shown as unavailable; never estimated.                                                                      |
| Hidden model reasoning       | Not captured, by design                                         | Out of scope                                                                                             | None.                                                                                                       |

## What the live run showed

- **Denials are visible two ways**: the plugin's `deny` event (rule, target, policy hash) and the stage's
  recorded denials. Both appeared for an `apply_patch` on a protected file and for a shell command outside
  the Executer's allowlist.
- **A call that errored has no completion event.** The Implementer `read` of a file that did not exist
  produced a request and an allow decision but no `tool.execute.after`, so the Inspector listed it as one
  _incomplete_ call. That is accurate (it did not succeed) but it means "incomplete" includes calls the
  runtime failed, not only calls whose events were lost; the event detail cannot yet tell them apart.
- **Paths arrive absolute for some tools** (`read`, `glob`, `apply_patch`) and repo-relative for others;
  the trace stores what the hook reported.
- **Not exercised live**: delegation through the `task` tool and child-session ancestry (this pipeline
  does not delegate), a command that completes with no reported exit code, plugin restart, and abort
  acknowledgement. These stay on the scripted-runtime evidence only.

## Claude Code and Codex, Tower-driven

These runtimes have no plugin reporting to the Tower. At the end of each stage the orchestrator records the
stage's denials (`policy`, `denied`, with the rule parsed from the refusal, or `CLAUDE-CODE-PERMISSION` /
`CODEX-PERMISSION` when the runtime's own rules refused) and its commands (`command`, with the exit code).
Checked live on macOS with `pnpm verify:inspector` (31 October 2026). Calls that were allowed are not on the
timeline, and events arrive when the stage ends, not as they happen.

## Fallback semantics

- **Unknown is a value.** `exitCode: null` renders as "unknown", never as pass or fail.
- **Before and after are separate events.** A permitted call whose completion never arrives is shown as
  _incomplete_ in the timeline and counted in coverage.
- **Coverage claims are bounded.** Producer sequence gaps prove loss between two received events; they
  cannot prove completeness before collection started or after an unacknowledged tail.
- **Manual OpenCode sessions** are a distinct observation source (`source: plugin`, `unresolved: true`) and
  are never presented as Tower-controlled runs until a persisted session link exists.

## Re-checking against a live runtime

1. Configure a provider and publish a binding (`pnpm demo:seed` creates a fixture repository).
2. Run `pnpm verify:run`, then `GET /api/runs/:id/events` and compare the observed categories with the
   table above.
3. Update the "needs live check" rows to _Observed live_ or record the fallback actually used.
