# Context optimization, review-loop control, token metrics and audit ledger

Status: implementation plan, executed phase by phase on branch `run-inspector-phase1`.
Prepared: 22 October 2026.

## 1. Why

A live "review the implementation and plan the next feature" request ran Research three times and
Planner three times, with a Reviewer pass after each attempt: 12 stages for one request. Stage
selection was already right (no Implement or Execute); the cost came from the rework loops:

- A rework discards the draft and re-sends only the feedback, so the stage re-investigates from scratch.
- Every re-review is a full review, so each round can raise new points and cause another round.
- Nothing stops a loop that is not making progress, and nothing reports what a run cost.

## 2. Goals, non-goals

Goals

1. Run only the stages a request needs (analysis → Research; planning → Research + Plan; a change → all).
2. Make a rework a **patch**: previous draft plus the blocking findings, edit only those points.
3. Limit rounds: per-stage caps, severity gating, scope-creep guard on re-review, no-progress stop.
4. Send each stage only the context it needs, bounded and measured.
5. Measure tokens and cost per stage, attempt, review and run; enforce an optional per-run token budget.
6. Make the trail manageable: scope decision, rounds, usage and budget events are audited and shown in one
   per-run ledger.

Non-goals

- No change to authority, permission compilation, or the review-gate guarantees. A blocking check, a human
  gate, a sensitive-path flag and an injection flag behave exactly as before.
- No hidden-reasoning capture. Usage is what the runtime reports.
- No billing-grade cost accounting: figures are the runtime's own, and absent when it reports none.

Anti-goal: a stage selection or round cap that silently drops work. Every decision is recorded with its reason.

## 3. Decisions (my calls; change them if wrong)

| Decision                                                                                                                   | Reason                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Stage scope is decided by a deterministic classifier at run start, with an explicit override                               | Auditable and testable; a model deciding its own scope is not a control                            |
| Ambiguous requests get the full pipeline, recorded as `default`                                                            | Wrongly narrow is worse than wrongly wide                                                          |
| New bindings default to 1 rework round; existing bindings keep their value                                                 | Rounds 2+ rarely fixed anything in the observed run; no surprise change for configured bindings    |
| When rounds are exhausted: `accept` (close with findings recorded as caveats) or `ask` (escalate to a human)               | Open question from the brief; default `accept` for new bindings, legacy bindings keep old logic    |
| Re-review only checks the previous findings; a new non-blocker finding is downgraded to minor                              | Stops reviewers inventing fresh work each round                                                    |
| Two reviews raising substantially the same blocking findings end the loop early                                            | A third identical round cannot help                                                                |
| Token figures come from the runtime's per-message `tokens` and `cost`; context size is an estimate (chars ÷ 4)             | Real where reported, labelled estimate where not                                                   |
| The manual (plain `opencode`) Orchestrator path gets the prompt rules, per-stage caps and usage events, not the classifier | The plugin never sees the user's original request, so it cannot classify it; documented as a limit |

## 4. Phases

Each phase ends with tests green and a commit-ready tree.

### Phase 1: Stage scope (`server/stage-scope.ts`)

- `selectStages(task, enabledStages, override?)` → `{ intent, stages, skipped, source, reason, matched }`.
- `startRun` creates only the selected `StageRun`s, stores `run.scope`, audits and traces the decision.
- `POST` run accepts optional `scope: 'analysis' | 'plan' | 'change'`.
- Orchestrator agent prompt rewritten with the same table and the economy rules.
- Tests: classifier table (including the observed request), negations, override, disabled stages, startRun.

### Phase 2: Review-loop control

- Types: `Budgets.reviewRoundsByStage`, `Budgets.onRoundsExhausted`; schema, defaults, compile, pipeline panel.
- `composeStagePrompt`: rework carries the previous draft and blocker/major findings only, with patch-only wording.
- `buildReviewPrompt`: round > 1 lists previous findings and asks only whether they are resolved.
- `decideVerdict`: scope-creep downgrade and `noProgress` detection; `nextReviewAction` honours both and the
  exhaustion policy.
- Plugin `core.js`: per-gate rounds and exhaustion policy mirrored; `normalizeVerdict` unchanged.
- Tests: every new rule, plus the legacy behaviour when the new fields are absent.

### Phase 3: Context optimization (`server/context-budget.ts`)

- Per-stage input matrix: direct dependencies in full, others as a bounded digest, repair failures and rework
  context always kept. Per-section and total character caps with head+tail clipping and an explicit marker.
- `composeStageContext` returns the prompt and a `ContextStats` record stored on the stage.
- Tests: matrix, clipping, totals, that nothing required for a repair is dropped.

### Phase 4: Usage and token budget (`server/usage.ts`)

- `usageOf(messages)` reads the runtime's assistant `tokens`/`cost`; stored on `StageRun.usage` and `AutoReview.usage`.
- `summarizeRunUsage(run)`: by stage, by purpose (work / rework / review), totals, rework share.
- `Budgets.maxRunTokens`: warning at 80% (audited once), escalation `token_budget_exhausted` at 100%.
- Plugin: assistant `message.updated` events become `usage` trace events (manual sessions).
- `computeMetrics` gains a usage section; `GET /api/runs/:id/usage`.
- Tests: extraction, summary arithmetic, budget warning and stop, metrics.

### Phase 5: Audit and log trail (`server/ledger.ts`)

- Audit kinds `scope`, `usage`, `budget`; trace category `usage`.
- `buildRunLedger(run)`: one ordered record of scope decision, each attempt (cause, duration, tokens, context
  estimate), each review round (verdict, findings, downgrades, action), budget events and the escalation.
- `GET /api/runs/:id/ledger`; Run Inspector gets a Usage and ledger panel; dashboard gets a usage summary.
- Tests: ledger ordering and content, API, UI render.

### Phase 6: Docs and verification

- README, `docs/status.md` (usage is now measured where the runtime reports it), operator notes.
- `pnpm typecheck`, `pnpm test`, `pnpm format:check`.

## 4b. Follow-up round

Added after the first round, on the same branch:

- Verifiable export v2 carries the run ledger (inside the digest), with a limit note on token figures.
- Plain `opencode` sessions: the plugin classifies the user's own message, enforces the scope on
  delegation, tells the Orchestrator to finish, and offers `/scope` as a human override. Usage events from
  those sessions are summed on the dashboard (`manualUsageSince`), apart from runs.
- Opt-in `skipReviewWhenClean` for Research and Plan (first round only, every automated check passed).
- `budget` webhook event.
- Compiler version 12 (plugin and generated command files changed).

Considered and **not** done: reusing the OpenCode session for a rework. The session link keeps the first
attempt's id, so the second attempt's trace events would be attributed to the first, and the transcript
would mix both attempts' commands, denials and tokens. Per-attempt evidence is a core guarantee here, so
the patch prompt (previous draft plus blocking findings) stays a fresh session.

## 5. Risks

- OpenCode may not report tokens on every path: usage is then recorded as `reported: false`, never as zero spend.
- Narrow scope on a misread request: mitigated by the `default` fallback, the override and the recorded reason.
- Plugin `core.js` is shared with deployed repositories: bump the compiler version so older deployments are
  republished (runs already refuse a deployment compiled by an older Tower).
- Live behaviour against a real provider is not verified here; the existing `pnpm verify:*` scenarios need one.
