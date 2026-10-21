# Run Inspector: runtime signal inventory (Phase 0)

Source of truth for what the Tower can and cannot observe. Derived from source inspection of
`server/assets/plugins/control-tower.js`, `server/opencode-server.ts` and the OpenCode REST message
shape the Tower already consumes (OpenCode 1.19.3 is installed on the development machine).

**Live verification status: pending** (`pnpm verify:inspector` prints exactly which rows below were observed live). No provider credentials were used, so none of the "needs live
check" rows below has been observed against a running model. `pnpm verify:run` / `verify:gate` exercise
the live path when a provider is configured; capture those runs against this table before claiming
coverage. Everything marked _Observed in code_ is exercised by the unit and API tests with a scripted
OpenCode (`server/orchestrator.run.test.ts`, `server/testing/fake-producer.ts`).

| Signal                       | Source                                                          | Status           | Fallback when absent                                                                   |
| ---------------------------- | --------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------- |
| Tool requested (before-hook) | plugin `tool.execute.before` (`sessionID`, `tool`, `callID`)    | Observed in code | None needed; absence of the event is a capture gap.                                    |
| Policy decision + rule       | `evaluateToolCall` in plugin; `deny()` posts to the Tower       | Observed in code | Denials also appear in the transcript as failed tool calls (`OPENCODE-PERMISSION`).    |
| Tool completed (after-hook)  | plugin `tool.execute.after` (`callID`, `args`, `output`)        | Observed in code | Missing completion stays **incomplete**; never inferred as success.                    |
| Command exit code            | REST transcript `part.state.metadata.exit` (`commandsRun`)      | Observed in code | After-hook `output.metadata.exit` is **needs live check**; otherwise `null` = unknown. |
| Session creation + ancestry  | plugin `event` → `session.created` (`info.id`, `info.parentID`) | Observed in code | Tower-created sessions are linked at creation; manual sessions stay unresolved.        |
| Delegation (task tool)       | `tool.execute.before/after` with `tool === 'task'`              | Observed in code | Child session id is **needs live check**; link by `parentID` ancestry instead.         |
| Agent owning a session       | `chat.message` hook, else Tower `/api/plugin/session/:id`       | Observed in code | Unknown agent is held to the read-only floor policy.                                   |
| Session error                | plugin `event` → `session.error`                                | Observed in code | Tower records a stage failure from the prompt call rejecting.                          |
| Abort acknowledgement        | REST `abort` returns a boolean                                  | Observed in code | Boolean means the runtime accepted the request, **not** that a child process died.     |
| Plugin restart behaviour     | Pipeline state persisted under `.opencode/control-tower/state`  | Observed in code | Outbox (Phase 2) persists producer sequence in the same state directory.               |
| Token/cost usage             | Not reported through the paths the Tower uses                   | Unsupported      | Shown as unavailable; never estimated.                                                 |
| Hidden model reasoning       | Not captured, by design                                         | Out of scope     | None.                                                                                  |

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
