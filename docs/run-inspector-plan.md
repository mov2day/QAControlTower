# Run Inspector: traces, audit, controls, and evidence ingestion

Status: proposed implementation plan; no implementation changes included.
Prepared: 21 October 2026.

## 1. Outcome and priority

Make every governed run understandable and reviewable: what happened, which agent acted, which policy applied, what evidence supports the outcome, and what a person can do next.

Delivery order is deliberate: historical correctness → durable traces and audit → inspection → operator controls → structured test evidence and failures. Existing policy enforcement and review gates remain authoritative throughout.

Primary user journey:

1. Open a running or completed run from its repository or dashboard.
2. Follow stage attempts, delegations, tool activity, permission decisions, and reviews in one chronological view.
3. Select an event to inspect its source, timing, input/output summaries, policy explanation, and linked evidence.
4. Distinguish an application test failure from an agent error, policy denial, Tower error, or ingestion problem.
5. Pause at a safe boundary, stop, review, or authorize a repair within existing permissions.
6. Export a verifiable record that preserves every attempt and identifies missing information.

Transparency means observable activity and recorded explanations. It does not mean exposing hidden model reasoning or assuming that an allowed tool succeeded.

## 2. Current implementation and gaps

| Area              | Current code                                                                                                        | Required change                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Run identity      | `src/types.ts`, `server/orchestrator.ts` capture policy version and stage summaries                                 | Persist the configuration and deployment snapshot used by each run.                             |
| Evidence export   | `server/evidence.ts` reads `binding.lastDeployment`                                                                 | Export historical run metadata; never substitute the latest deployment.                         |
| Stage attempts    | `server/orchestrator.ts` resets implement/execute summaries on repair; `server/run-logic.ts` supplies reset helpers | Preserve complete attempt records before starting another attempt, including review revisions.  |
| Audit history     | `server/audit.ts` caps the array at 1,000; SQLite mirrors collection deletions                                      | Separate durable append-only audit storage from the recent UI window.                           |
| Persistence       | `server/sqlite-store.ts` maintains in-memory state and logs persistence errors                                      | Critical control acknowledgement must depend on durable commit; expose storage degradation.     |
| Plugin collection | `server/assets/plugins/control-tower.js` uses best-effort signed callbacks                                          | Add stable event IDs, correlation, durable retry, acknowledgements, and explicit coverage gaps. |
| Correlation       | Orchestrator session ownership is held in a runtime map                                                             | Persist session-to-run/attempt relationships and validate authenticated binding ownership.      |
| UI                | `RunTimeline.tsx` shows stage summaries; `AuditFeed.tsx` displays a recent window                                   | Add paginated run inspection and searchable global audit.                                       |
| Controls          | Review and cancel exist; no explicit safe-boundary pause                                                            | Define persistent transitions and control request outcomes.                                     |
| Browser evidence  | `docs/status.md` explicitly marks screenshot/trace capture as absent                                                | Ingest structured reports and attachments with provenance and limits.                           |

These observations are from source inspection, not a live OpenCode verification. Phase 0 must establish which runtime events are actually available.

## 3. Scope and boundaries

### First complete release

- Run configuration snapshots and preserved stage/review attempts.
- Durable, correlated traces and audit events with coverage indicators.
- Run Inspector plus global audit search and event deep links.
- Existing review/stop actions strengthened; safe-boundary pause/resume added.
- Explicit human authorization of a new repair attempt when configured.
- Versioned generic test-result ingestion, JUnit XML ingestion, and Playwright report ingestion.
- Logs, screenshots, and downloadable trace/video artifacts linked to attempts and tests.
- Evidence export with hashes, provenance, coverage, and retention information.
- Restart recovery, storage failure behavior, permissions, and migration coverage.

### Deferred

- AI root-cause diagnosis, automatic issue creation, flake analytics, release readiness scoring.
- Other agent runtimes, hosted multi-tenant storage, repository-scoped RBAC redesign.
- Arbitrary mid-tool suspension, undoing executed shell commands, or resuming a cancelled model session.
- Public artifact links or external telemetry services.
- Embedded interactive Playwright trace viewer: first provide a verified authenticated download; assess local viewer integration separately.

Manual OpenCode sessions remain supported as a distinct observation source. They must not be silently represented as fully Tower-controlled runs.

## 4. Proposed user experience

Run route: `/runs/:runId`, with a shareable event selection and filters in the URL. Existing repository run summaries link here.

### Overview

Show task, repository, initiating actor, run outcome, current stage, elapsed time, policy snapshot, review status, and evidence coverage. Keep execution outcome and collection health separate: a test can pass while its screenshot is unavailable.

### Timeline

Group events by stage and attempt, retaining a chronological view and parent/child delegation links. Filters: stage, attempt, agent, event type, outcome, time range, and text. Provide an attention-only filter, follow-live toggle, and a clear disconnected/stale indicator. New events must not move the user's selected event or scroll position unexpectedly.

### Event details

Show source identity, source and receipt timestamps, tool or command, completion/exit state, redacted inputs and outputs, applicable decision rule, policy hash, related events, and artifacts. Explain unavailable fields explicitly. Display recorded rule evaluation separately from any later policy simulation.

### Evidence and failures

Show test suites/cases, retries, failures, command logs, screenshots, diffs, and artifact integrity. Each failure links back to the relevant attempt and event. A command with a nonzero exit is an execution failure until structured test evidence identifies an assertion failure; a missing exit code is unknown.

### Reviews and controls

Display deterministic checks, independent review rounds, human decisions, reasons, actor identities, and evidence available at decision time. Available controls depend on server permissions and state. A requested action remains visibly pending until acknowledged.

### Global audit

Route `/audit`. Search by actor, repository, run, action, outcome, rule, and time range. Link events to runs and attempts. Show verification coverage, retained history boundary, and checkpoint information. Keep the sidebar as a compact recent-activity feed.

## 5. Data model and storage

Use dedicated SQLite tables for high-volume records, not growing arrays in `/api/state`. Introduce explicit schema migrations and a repository interface for transactions and queries. Preserve JSON-mode installations through a backed-up, explicit migration into SQLite before enabling the new capture features; existing JSON-mode behavior continues until migration.

| Record                   | Main fields and rules                                                                                                                                                                                                                                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RunSnapshot              | Run ID; snapshot schema/hash; binding/deployment identity; policy/compiler/plugin versions; effective agent configuration and model IDs; pipeline, budgets, review settings; instruction/skill hashes; organisation-policy hash; start commit and dirty-worktree summary when available. Exclude secrets. |
| StageAttempt             | Unique ID; run/stage; ordinal; attempt cause; previous attempt; agent/model/session; start/end; output/diff references; outcome. Completed attempts are not overwritten.                                                                                                                                  |
| SessionLink              | Binding, session, parent session, run, attempt, agent, source; persisted ownership verified against signed callbacks.                                                                                                                                                                                     |
| TraceEvent               | Schema; event ID; server sequence; producer ID/sequence; source/receipt time; binding/run/attempt/session/call/parent IDs; category; status; policy decision reference; redacted payload or artifact reference.                                                                                           |
| AuditEvent               | Versioned canonical payload; actor ID/name/role at action time; action/target/reason; correlation; before/after state references where appropriate; hash chain fields.                                                                                                                                    |
| ControlRequest           | Request ID/idempotency key; actor; reason; expected run revision; requested action; requested/acknowledged/completed/rejected timestamps; result.                                                                                                                                                         |
| Artifact                 | ID; binding/run/attempt/test references; safe display name; content hash; MIME/size; storage key; origin; redaction and availability status; retention date.                                                                                                                                              |
| TestExecution/TestResult | Import ID; attempt; framework; suite/test identity; project/browser/parameters; retry number; status/duration; assertion/error; artifact references.                                                                                                                                                      |
| FailureRecord            | Category; severity; source event/test; attempt; fingerprint version; observation versus inference; related repair and resolution evidence.                                                                                                                                                                |
| IngestionReceipt         | Producer/import ID; payload hash; parser version; validation outcome; accepted/rejected counts; linked records; processing status.                                                                                                                                                                        |

Snapshot semantics: run planning and attribution use the captured configuration. Emergency denial and revocation always use current restrictions. A republish that changes the runtime policy during a run must stop progression at a boundary and require a new run; it must never silently relabel the old run. Record the effective policy hash on observed decisions, including any mid-run change.

Retain secret-free instruction/configuration content where needed for historical review in a protected snapshot store; hashes alone prove identity but cannot reconstruct content. If policy disallows content retention, show hash-only availability. Legacy runs receive `snapshot unavailable`; never manufacture a historical snapshot from current settings.

Use cursor pagination and indexes for run/sequence, attempt/sequence, actor/time, binding/time, and test identity. Keep artifact bytes outside database rows. Keep summaries bounded and derive them from durable records.

## 6. Trace collection and reliability

Initial event vocabulary:

- Run accepted/started/completed/failed/cancel requested/cancel confirmed.
- Stage attempt started/completed/failed; repair or review revision started.
- Session created; delegation requested/started/completed.
- Tool requested; policy allowed/denied; tool completed/failed/interrupted.
- Command completed with reported exit code; output or artifact reference.
- Automated check/review recorded; human decision recorded.
- Pause requested/reached; resume requested/completed.
- Report/artifact received, rejected, unavailable, or expired.
- Capture gap, producer restart, and recovery outcome.

Implementation rules:

1. Instrument Tower lifecycle first; add plugin before/after hooks only for runtime fields confirmed by Phase 0.
2. Treat a before-hook permission result and an after-hook completion as distinct events. Missing completion stays incomplete.
3. Generate producer event IDs before delivery. Server acknowledgements occur only after durable commit. Duplicate ID with identical content returns the original receipt; different content is rejected.
4. Use a bounded local plugin outbox with batch retry/backoff and persisted producer sequence. Cap bytes and age, record lost ranges where possible, and expose health. Sequence gaps cannot prove complete coverage before collection started or after an unacknowledged tail.
5. Existing local policy enforcement continues during Tower outages. For Tower-managed progression, degraded required audit capture prevents new stages until recovered; never claim complete evidence during an outage.
6. Store both source and receipt times. Use server sequence for pagination and explicit causal IDs for relationships; do not infer causality solely from wall clocks.
7. Associate sessions using persisted mappings. Validate binding/run/attempt ownership from authenticated identity, not client claims. Retain unresolved manual-session events separately until defensibly correlated.
8. On restart, reconcile known sessions with runtime state. Mark uncertain attempts interrupted/recovery-required and require operator action before any replay that could repeat side effects.

## 7. Audit integrity and retention

Separate audit decisions from verbose trace payloads. Audit points to event IDs and evidence hashes; high-volume output does not inflate the control ledger.

- Append new durable audit rows transactionally with control transitions.
- Replace the 1,000-event persistence cap with a recent-memory/query window only.
- Version canonical audit serialization, including all new identity and correlation fields; retain legacy hash verification rules.
- Verify requested ranges with their predecessor anchors; expose checked range, missing ranges, legacy unchained records, and known retention boundaries.
- Export chain head/checkpoints so reviewers can detect changes relative to a previously trusted export. A hash chain alone does not prove authenticity or detect deletion of its newest tail without a trusted external anchor.
- Use application-level append-only permissions; describe the log as tamper-evident, not tamper-proof against a database administrator.
- Default to no automatic audit deletion in the first release. Artifact retention is configurable; expiry leaves metadata and an explicit tombstone. Trace retention requires an explicit policy and visible coverage boundary.
- Record export creation and artifact access without including tokens or raw sensitive payloads. An export is a fixed snapshot with a cutoff sequence; its creation event may follow that cutoff.

## 8. Operator control semantics

Add `pause_requested`, `paused`, and `cancelling` states, plus revision numbers for concurrent updates. Recovery uncertainty should be represented explicitly, rather than left indefinitely as running.

| Action           | Proposed permission  | Behavior                                                                                                                                                          |
| ---------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inspect/export   | Existing read        | Authenticated access to retained, sanitized evidence.                                                                                                             |
| Request pause    | Reviewer/owner/admin | Finish the active stage and its required automated review; launch no next work or repair. If already awaiting human review, retain that gate and record the hold. |
| Resume           | Owner/admin          | Resume from a confirmed boundary after validating policy, revocation, pending gates, and capture health.                                                          |
| Approve/reject   | Existing review      | Applies to the exact attempt and current revision; mandatory reason. Approval cannot clear an operator pause or override a non-overridable block.                 |
| Stop             | Existing cancel      | Persist intent, request runtime abort, expose confirmation or uncertainty; prevent subsequent stages immediately.                                                 |
| Authorize repair | Owner/admin          | New linked attempt within configured budget; preserve the original failure. Required review gates still apply.                                                    |
| Change retention | Admin                | Explicit policy update with reason and audit event.                                                                                                               |

Before starting each stage, repair, and reviewer revision, check the persisted control state. Serialize state transitions and return conflict responses for stale revisions. Idempotent retries must not create another stage or review decision. If pause arrives after dispatch, report that the current operation is already running and the pause applies at the next boundary.

For the first release, terminal cancelled/failed runs remain terminal; retry creates a linked new run where needed. Do not implement arbitrary rewind. Stop is not rollback and may not terminate descendants of an already launched shell command; distinguish runtime acknowledgement from confirmed external-process termination.

Audit actor, reason, previous/next state, affected attempt, and acknowledgement for every intervention. Emergency deny/revocation includes paused and pause-requested runs in its handling.

## 9. Evidence and failure ingestion

Deliver adapters behind one normalized contract:

1. Versioned generic JSON test results for agent-produced or external runner evidence.
2. JUnit XML for broad compatibility, preserving parser/source provenance.
3. Playwright JSON reports plus explicit attachment manifests; confirm supported report versions against fixtures during implementation.

Support owner-authorized manual imports and scoped producer credentials for automated imports. A producer can submit only to its assigned binding/run/attempt. Existing plugin HMAC transport remains available for trusted metadata; it does not establish that a test's assertion is true.

Ingestion pipeline:

1. Authenticate and validate schema, ownership, body/file limits, and idempotency key.
2. Stream uploads to quarantine storage; validate content type and calculate digest.
3. Parse reports under size/depth/time limits. Disable XML external entities; reject archive traversal, symlink escapes, excessive decompression, and malformed inputs.
4. Normalize test cases and retries while retaining the source report reference and parser version.
5. Validate attachment references; never accept an arbitrary server path or fetch a submitted URL automatically. Prefer direct bounded uploads. Optional local collection must resolve under explicitly configured output roots with symlink-safe checks.
6. Commit results, artifact references, failures, receipt, and audit event consistently. Rejected imports cannot alter run outcomes or partially publish accepted-looking results.
7. Publish the receipt and link results into the run timeline. Handle late evidence as a new event; never rewrite the evidence available at an earlier approval.

Failure categories: `test_assertion`, `test_environment`, `agent_execution`, `policy_denial`, `tower_system`, and `evidence_ingestion`. Preserve unknown classifications. Do not infer application defects from a shell exit alone.

Fingerprints group similar observations within an explicit scope; they do not merge distinct test retries or prove flakiness. A repaired failure is resolved only by linked verification evidence and required reviews.

Test results are supporting evidence, not a new route to mark a governed run passed. Imported passes cannot override command failures, policy denials, deterministic blockers, or review gates.

## 10. Privacy and artifact handling

Redact known credentials and sensitive fields before persistent capture; store redaction markers and policy version. Default tool payload capture to metadata and bounded summaries, with explicit opt-in for detailed content. Restrict full prompt/content capture independently from event metadata.

Serve every artifact through authenticated, permission-checked endpoints with safe content headers. Render text as text. Do not render uploaded HTML/SVG as trusted application content. Screenshots and videos may contain sensitive information; provide capture exclusions and retention controls, and do not promise automatic visual redaction. No raw secret reveal in the initial release.

Digest the bytes actually retained; distinguish original-producer hashes from stored/redacted-content hashes. A checksum proves consistency with a manifest, not the truth of the source.

## 11. Proposed API surface

Endpoint names are implementation targets, to be reconciled with existing routing and role mapping.

| Endpoint                                         | Purpose                                                          |
| ------------------------------------------------ | ---------------------------------------------------------------- |
| `GET /api/runs/:id`                              | One run summary, control state, coverage, and revision.          |
| `GET /api/runs/:id/snapshot`                     | Historical sanitized configuration and provenance.               |
| `GET /api/runs/:id/attempts`                     | Preserved stage and review attempts.                             |
| `GET /api/runs/:id/events?after=...`             | Cursor-paginated filtered trace.                                 |
| `GET /api/runs/:id/artifacts`                    | Artifact metadata and availability.                              |
| `GET /api/runs/:id/tests` / `failures`           | Structured results and categorized failures.                     |
| `GET /api/artifacts/:id/content`                 | Authenticated content/download.                                  |
| `GET /api/audit?cursor=...`                      | Expanded server-side filters and stable pagination.              |
| `GET /api/audit/verify`                          | Version-aware chain and coverage verification.                   |
| `POST /api/runs/:id/pause`, `/resume`, `/repair` | Reasoned, revision-checked, idempotent controls.                 |
| Existing `/review` and `/cancel`                 | Extend with reason/revision/request identity.                    |
| `POST /api/plugin/events`                        | Authenticated event batches with durable receipts.               |
| `POST /api/runs/:id/ingestions`                  | Report/manifest submission and receipt.                          |
| `POST /api/runs/:id/artifacts`                   | Bounded authenticated artifact upload.                           |
| Existing `/evidence`                             | Version 2 manifest/export; preserve legacy verification support. |

Use focused cursor polling first, keeping the existing authentication model and two-second refresh expectation. Full traces must never be returned by `/api/state`. Add streaming only if measured latency/load warrants it.

## 12. Delivery phases and acceptance criteria

### Phase 0 — Runtime and contract verification

Work: inventory available OpenCode hook fields, command exit reporting, delegation ancestry, abort acknowledgements, plugin restart behavior, and report fixtures. Create a deterministic fake producer for repeatable tests. Document unsupported observations.

Files: plugin hooks, `server/opencode-server.ts`, `server/opencode-cli.ts`, integration fixtures, this plan.

Acceptance: a small governed test run demonstrates which IDs and outcomes can be observed; unavailable signals have explicit fallback semantics. This phase does not require implementing a new agent adapter.

### Phase 1 — Historical truth and durable foundations

Work: schema migrations; run snapshots; preserved attempts; persisted session mapping; durable audit repository; transactional critical transitions; legacy compatibility and recovery metadata.

Files: `src/types.ts`, `server/orchestrator.ts`, `server/run-logic.ts`, `server/stage-review.ts`, `server/sqlite-store.ts`, `server/store.ts`, `server/audit.ts`, `server/evidence.ts`; new persistence/snapshot modules.

Acceptance:

- Republish or edit a binding after a run; historical evidence remains unchanged apart from export metadata.
- Two repair attempts and review revisions retain their complete original outputs, commands, reviews, and diffs.
- More than 1,000 events remain queryable after restart.
- A failed durable control write is reported as failed and does not dispatch a new stage.
- Old runs show unavailable provenance instead of fabricated snapshot fields.

### Phase 2 — Correlated capture and query APIs

Work: event schemas, producer IDs, durable outbox/receipts, ownership validation, redaction, indexed queries, version-aware audit verification, ingestion health.

Files: plugin/core assets, `server/schemas.ts`, `server/index.ts`, `server/security.ts`; new trace and audit repositories.

Acceptance: duplicate, out-of-order, delayed, and restart-replayed events correlate without duplication; cross-binding events are rejected; incomplete calls and producer gaps remain visible; secrets in fixtures never enter persisted output.

### Phase 3 — Run Inspector and audit exploration

Work: dedicated routes, timeline and event drawer, snapshot/attempt views, evidence coverage, server-filtered audit search, existing review/stop controls, error/loading/empty states.

Files: `src/App.tsx`, `src/api.ts`, `src/hooks/useTower.ts`, existing timeline/audit components; new inspector components and focused hooks.

Acceptance: a user navigates from a failed run to the command, applicable policy, reviewer decision, and original attempt; deep links survive reload; reconnect preserves selection; role-ineligible actions are unavailable and rejected by the API; keyboard navigation works.

Milestone A: usable tracing and audit release, before new test ingestion.

### Phase 4 — Controlled intervention

Work: pause/resume state machine, request acknowledgements, reasons, concurrency checks, configured repair authorization, restart reconciliation, updated revocation/emergency handling.

Files: orchestrator, reviewer, security/schemas/routes, inspector controls, metrics and status renderers affected by new states.

Acceptance: pause during execution starts no next stage or repair; approval while paused does not resume; competing review/resume requests produce one transition; restart does not duplicate side effects; stop uncertainty is visible; current emergency restrictions always win.

### Phase 5 — Evidence ingestion and failure views

Work: generic JSON and JUnit adapters first; Playwright adapter next; quarantine/artifact storage, upload permissions, test/failure repositories, receipts, evidence UI, export v2.

Files: new `server/ingestion/` and artifact modules, schemas/routes/security, evidence exporter, inspector tests/evidence panels.

Acceptance: ingest passing/failing/skipped/retried tests and screenshot/log/trace attachments; reject malformed, cross-run, duplicate-conflicting, oversized, and path-escaping inputs; show missing attachments; imported passes never bypass governance; late reports retain their arrival time and original review context.

### Phase 6 — Operational hardening and release

Work: retention/tombstones, export manifests and checkpoints, migration backup/restore rehearsal, storage-pressure behavior, performance checks, live runtime verification, operator documentation.

Files: storage/export/retention modules, `e2e/`, `scripts/verify.ts`, README, status and demo documents.

Acceptance: end-to-end demonstration of failure → investigation → pause/review → authorized repair → verification → evidence export; artifact mutation is detected; legacy verification works; no orphaned live session is silently rerun after restart.

Dependencies: Phase 0 → 1 → 2 → 3 → 4 → 5 → 6. Adapter fixture preparation can happen earlier, but UI must not claim coverage before durable capture exists.

## 13. Test and verification plan

- Unit: canonical snapshots; attempt lineage; versioned hashes; failure classification; report parsing; redaction; state transitions; pagination; idempotency conflicts.
- Integration: transactional state/audit writes; disk-full/write failure; producer replay; binding isolation; API permissions; artifact lifecycle; late reports; run policy changes; restart recovery.
- UI: filtering and deep links; keyboard access; honest unknown/incomplete states; review context; double-click prevention; conflict recovery; disconnected capture health.
- Live verification: actual OpenCode tool hooks and delegation, denied action, command failure, review gate, pause boundary, stop acknowledgement, and Playwright-produced artifacts. If provider credentials are unavailable, report live verification as pending rather than passing.
- Performance target, to validate on documented hardware: 100,000 retained trace events across runs, 10,000 in one run, bounded pages of at most 200 events, and p95 filtered query under 500 ms. Establish measured limits before publishing capacity claims.
- Export verification: alter an artifact or manifest and verify detection; distinguish digest correctness, chain validity, and coverage completeness.

Run the repository unit suite, typecheck/build, and relevant Playwright flows for each implementation slice. Broaden checks when shared contracts or storage semantics change.

## 14. Delivery sizing and decisions

Provisional effort for one engineer familiar with the project, including tests: Phase 0 (1–2 days), Phase 1 (4–6), Phase 2 (4–6), Phase 3 (3–5), Phase 4 (3–5), Phase 5 (5–8), Phase 6 (3–5). Total: 23–37 engineering days. Re-estimate after Phase 0; runtime capture limitations and migration scope are the largest uncertainties. These are planning estimates, not a delivery commitment.

Defaults used to keep the plan actionable:

- SQLite is the durable inspection store; JSON installations migrate explicitly.
- Local artifact storage; no cloud service dependency.
- Metadata and redacted summaries by default; no hidden reasoning capture.
- Safe-boundary pause; no arbitrary session rewind.
- Existing role hierarchy; separate scoped ingestion credentials.
- No automatic audit deletion initially; configurable artifact retention.
- Generic/JUnit ingestion before Playwright-specific rendering.

## 15. Completion checklist

- A reviewer can identify who acted, under which historical policy, and what happened for every captured attempt.
- Missing, expired, delayed, or unsupported evidence is visible.
- No repair or review revision destroys earlier evidence.
- Control decisions have durable identity, reason, revision, and acknowledgement.
- Failure categories are grounded in evidence and do not overstate root cause.
- Imported results cannot bypass run permissions or review gates.
- Historical exports remain attributable after republishing and restarting.
- Authentication, redaction, retention, migration, and recovery behavior are tested and documented.
