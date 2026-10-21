# Run Inspector: operator guide

The Run Inspector makes every governed run reviewable: what happened, which agent acted, which policy
applied, what evidence supports the outcome, and what a person can do next. It records **observable
activity and recorded explanations**. It does not capture hidden model reasoning, and it does not assume
an allowed tool succeeded.

The design and acceptance criteria are in [run-inspector-plan.md](run-inspector-plan.md); what the
runtime can and cannot report is in [run-inspector-runtime.md](run-inspector-runtime.md).

## Requirements

SQLite is the durable store (the default). A Tower still on a `.json` state file keeps working but cannot
capture traces, accept test evidence or export v2, and says so in the UI. Move over explicitly:

```bash
pnpm migrate:sqlite                       # backs up control-tower.json, creates control-tower.db, verifies the audit chain
```

Databases from earlier versions are upgraded in place on start; a copy is written beside them first
(`control-tower.db.pre-vN.bak`).

## Where to look

| Route              | What it is                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `/runs/:runId`     | One run: overview, controls, trace timeline, event details, attempts, snapshot, test evidence |
| `/audit`           | The full durable audit log with server-side filters and chain verification                    |
| Sidebar _Activity_ | A compact recent feed that links to `/audit`                                                  |

Filters, the selected event, and the attempt are in the address, so a view can be shared:
`/runs/run_x?event=tower-abc&attention=1&attempt=att_y`.

### Reading the timeline

- Events are grouped by **attempt** (a repair or a reviewer revision starts a new one; earlier ones are
  kept whole under _Attempts_). Order within a group is **arrival order**, so new events never reorder what
  you are looking at. Source time and receipt time are both shown; a late event is marked _delayed_.
- A **permitted call with no completion event is "incomplete"**, never "succeeded". A command with a
  non-zero exit is an **execution failure** until a test report explains it; a command with no reported
  exit code is **unknown**.
- Policy decisions show the rule and the policy hash **at the time**. That is a record, not a
  re-evaluation against today's settings.
- _Evidence coverage_ lists incomplete calls, missing sequence numbers, ranges a producer reported lost,
  events no run claimed, and trace removed under a retention policy. It is collection health, separate
  from the run's outcome.
- **Follow live** is opt-in. A _Disconnected_ banner means the Tower stopped answering; what is on screen
  is kept and polling resumes from the last event received.

## Controls

| Action           | Role                   | Behaviour                                                                                                                                                                                                                                                                   |
| ---------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approve / reject | reviewer, owner, admin | Mandatory reason. Applies to the exact attempt and revision you saw. Approval cannot clear a pause or an emergency deny.                                                                                                                                                    |
| Pause            | reviewer, owner, admin | The running operation finishes (and its automated review); nothing new starts: no next stage, repair or revision. At a human gate the gate is kept and a hold is recorded.                                                                                                  |
| Resume           | owner, admin           | Only from a confirmed boundary, after re-checking revocation, emergency deny, a republished policy, pending gates and storage health.                                                                                                                                       |
| Authorize repair | owner, admin           | When a binding sets `governance.repairAuthorization = "human"`, a failed Execute stops until a person authorizes each attempt, within the repair budget. The failure is preserved.                                                                                          |
| Stop             | reviewer, owner, admin | Intent is stored first, then the runtime is asked to abort, then the outcome is stored. "Stopped" means no further stage starts. It does not undo work, and it cannot prove a process a command already started has ended; the request shows whether the runtime confirmed. |
| Retention        | admin                  | Explicit policy with a reason; audited.                                                                                                                                                                                                                                     |
| Import evidence  | owner, admin           | See below.                                                                                                                                                                                                                                                                  |

Every request carries a **request id** (retries return the original outcome; reusing an id for something
else is refused) and the **revision** you were looking at (a stale revision is refused with the current
one). Every request is audited with actor, role, reason, previous and next state, and acknowledgement.
Idempotency keys may also be sent as an `Idempotency-Key` header.

**Run states added:** `pause_requested`, `paused`, `cancelling`, `recovery_required`.

**Restart.** A run that was in flight when the Tower stopped is not restarted silently. It becomes
`recovery_required`; an owner or admin resumes it, which runs the interrupted stage again as a **new
attempt** and keeps the interrupted one. A stop that was in progress is completed.

**Republishing during a run.** The run stops at the next stage boundary and a new run is needed; the old
run is never relabelled with the new policy.

## Test evidence

Test results are **supporting evidence**. They never mark a governed run passed, clear a failure, or satisfy
a review gate, whatever they say. A report that arrives after the run finished or was reviewed is
recorded with its arrival time and the review state it arrived into.

Formats (all normalised to one model; the parser version is recorded):

- **Generic JSON** (`schema: 1`): `{ schema, framework, tests: [{ suite, name, status, retry, durationMs, error: { message, stack, kind }, attachments: [{ name, sha256 | artifactId | path }] }] }`.
- **JUnit XML**, including Surefire `flakyFailure` / `rerunFailure` retries. DOCTYPE and entity declarations are refused; depth, size and element count are bounded.
- **Playwright JSON reporter**, checked against a real 1.63 report (`server/ingestion/fixtures`). Older or unstated versions import with a warning.

### Importing

UI: _Test evidence → Imports_. API:

```bash
curl -X POST "$TOWER/api/runs/$RUN/ingestions" \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -H "idempotency-key: ci-build-4821" \
  -d '{ "format": "playwright", "attemptId": "att_…", "report": { … },
        "manifest": [{ "path": "test-results/a/trace.zip", "artifactId": "art_…" }] }'
```

Attachments never come from a path or URL in the report. They arrive as:

1. an earlier upload (`POST /api/runs/:id/artifacts?name=…&attemptId=…`, raw body, `Content-Type` and an
   optional `X-Artifact-Sha256`), referenced by `artifactId` or `sha256`;
2. a body embedded in the report (up to 2 MB);
3. for a signed-in operator only, a `localPath` under a folder listed in **`CT_EVIDENCE_ROOTS`**
   (path-delimited). Absolute paths, `..`, and any symbolic link are refused.

A name in the report with no matching file is recorded as **missing**, with the reason, and shown as such.

**CI credentials.** An owner or admin issues a short-lived token for one run (and optionally one attempt):
`POST /api/runs/:id/ingestion-credentials` (`ctp_…`, shown once, stored hashed). It can submit reports and
artifacts for that run and nothing else; it cannot read, control or touch any other run.

### Failures

Categories: `test_assertion`, `test_environment`, `agent_execution`, `policy_denial`, `tower_system`,
`evidence_ingestion`, and `unknown`. The Tower classifies from the error text and does not guess a root
cause: a timeout or an unrecognised error stays `unknown`. _Observed_ and _inferred_ are kept apart. A
**fingerprint** groups similar failures within one repository; it does not merge retries or prove
flakiness. A failure counts as **resolved** only when a later attempt passes the same test **and** that
attempt's required reviews are in; passing first shows as _awaiting required review_.

### Artifacts

Served only through authenticated endpoints. Images and video render in the page; text renders as text;
everything else (HTML, SVG, XML, archives, anything unknown) is a download with `nosniff` and a
`default-src 'none'` CSP. Uploads are checked against their first bytes, size-limited while streaming,
and held in quarantine until checked. Text is redacted for known credential shapes; the SHA-256 shown is
of the bytes **kept**, with the producer's hash alongside when it differs. Pictures and video cannot be
redacted automatically and may contain sensitive information. If the bytes on disk stop matching their
hash, the artifact is reported as changed and is not served.

Limits: 20 MB reports, 100 MB per artifact, 1 GB per run, and a 256 MB free-space reserve below which new
evidence is refused with a clear message instead of filling the disk.

## Retention

`PUT /api/retention { artifactDays, traceDays, reason }` (admin). Defaults keep everything.

- **Artifacts** past their date lose their bytes; the record stays as a tombstone (`expired`, hash and
  name retained).
- **Trace** is thinned only for **finished** runs, and the run's coverage then states how many events were
  removed and before when.
- **Audit history is never deleted automatically.** The `audit` table also refuses `UPDATE` and `DELETE`
  at the storage layer (application-level append-only; a database administrator can still bypass it, and
  the chain would then show it).

## Verifiable export

`GET /api/runs/:id/evidence?version=2&download=1` (the v1 export remains). The bundle fixes a cutoff and
contains the run, its **historical** snapshot, every attempt, the run's audit events with the global chain
verdict and head, the trace (with a digest over every event), coverage, test results, failures, an
artifact manifest with hashes, import receipts and the retention policy. Making the export is itself
audited, after the cutoff.

Verify it without the Tower:

```bash
pnpm verify:export run_x-evidence-v2.json data/artifacts [seq:hash-of-a-head-you-trusted]
```

Three separate verdicts are reported, because they answer different questions:

1. **File digest**: the file is exactly what was exported.
2. **Audit chain** (and artifact bytes, when you supply them): nothing was altered since it was recorded.
3. **Coverage**: whether the record is complete enough to rely on, and every reason it is not.

A hash chain cannot show that the **newest** events were deleted. Keep a chain head from an earlier
export and pass it as the third argument to detect a rolled-back history.

## Backup and restore

```bash
pnpm backup                               # consistent copy of data/control-tower.db, then verified
pnpm backup:check path/to/copy.db         # integrity_check, row counts, audit chain
```

Copy `data/artifacts/` with ordinary tools (files are named by hash). To restore, stop the Tower and
point `CT_DATA_FILE` at the copy. The restore rehearsal is covered by `server/export-v2.test.ts`.

## Storage degradation

Control actions (start, approve, reject, pause, resume, stop, import) are acknowledged only after the
database commits. If the write fails, the request fails, memory is restored, nothing is dispatched, and
`/api/state` reports `storage.degraded`. While storage is degraded a run holds at its next boundary instead
of starting new work, and cannot be resumed until storage recovers. Revocation and emergency deny never
depend on storage: they stop the work first and record in memory if they must.

## Capacity

Measured with `pnpm bench:trace` on an Apple M1, 8 GB, Node 22.17, SQLite (file-backed and in-memory
alike): 99,991 events across 100 runs, 10,000 in the largest, ingested at about 19,000 events/s. Pages of
200 events, p95: first page 1.4 ms, a page 80% in 1.2 ms, attention filter 1.1 ms, category + status
1.4 ms, text search 3 ms, attempt filter 0.9 ms; coverage for the 10,000-event run 23 ms. The target was
p95 under 500 ms. Treat this as one machine's figure; run the benchmark on yours before quoting capacity.

## Known limits

- **Live runtime verification is partial.** One real governed run (Implement then Execute) was observed;
  see [run-inspector-runtime.md](run-inspector-runtime.md) for which signals that covered and which it did
  not (delegation ancestry, missing exit codes, plugin restart and abort acknowledgement are still
  scripted-only). `pnpm verify:inspector` repeats it.
- An _incomplete_ call may be one the runtime failed (no after-hook fires on error) as well as one whose
  events were lost; the Inspector does not yet distinguish them.
- Stop is not rollback, and may not end processes a command already launched.
- A manual OpenCode session is a separate observation source: its events are kept, marked _unclaimed_, and
  never shown as a Tower-controlled run.
- The trace is observation, not proof. An allowed tool's success is only known if a completion arrived.
- The embedded interactive Playwright trace viewer is not included; trace zips download.
- Artifact files removed after an import is rolled back are swept by the hourly orphan sweep (after a
  one-hour grace period), not immediately.
