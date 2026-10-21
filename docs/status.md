# Status against the runbook

What [plan.MD](plan.MD) asks for, and what exists. "Verified" means exercised by an automated test in
this repository; the live-model scenarios (`pnpm verify:*`) need a configured OpenCode provider and were
**not** run as part of this work.

| Runbook item                                                            | State                                                                                                                                                             | Where                                               |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Repository-level agent profile, versioned publish                       | Done, verified                                                                                                                                                    | `server/compile.ts`, `deploy.ts`                    |
| Selected skills only; unselected rejected at load                       | Done, verified                                                                                                                                                    | compiled `skill` permission + plugin                |
| Path / shell / network authority, delegation, budgets                   | Done, verified                                                                                                                                                    | `catalog.ts`, `compile.ts`, plugin                  |
| Effective-permissions preview                                           | Done                                                                                                                                                              | read back from `opencode debug agent`               |
| System instruction versions: hash, diff, approval                       | Done, verified                                                                                                                                                    | `server/instructions.ts`, history panel             |
| Skill hashes, drift stops runs                                          | Done, verified                                                                                                                                                    | `skillDrift`, deployment record                     |
| Org ∩ repo policy (denials, network hosts)                              | Done, verified                                                                                                                                                    | `server/org-policy.ts`                              |
| Workspace layer between org and repo                                    | **Not built** (two layers: org and repository)                                                                                                                    |                                                     |
| RBAC: viewer / reviewer / owner / admin                                 | Done, verified                                                                                                                                                    | `server/security.ts`                                |
| Signed, expiring policy; fail closed or grace                           | Done, verified                                                                                                                                                    | `signPolicy`, plugin `policyTrust`                  |
| Run timeline, evidence (diff, commands, denials, policy, hashes)        | Done, verified (historical snapshot per run; every attempt kept)                                                                                                  | `server/evidence.ts`, `server/run-logic.ts`         |
| Run Inspector: correlated trace, audit search, operator controls        | Done, verified against a scripted runtime; **live runtime check pending**                                                                                         | `docs/run-inspector.md`                             |
| Browser trace / screenshot evidence                                     | Done as **ingestion**: Playwright/JUnit/generic reports, screenshots, traces, logs as hashed artifacts. The Tower does not drive a browser or capture them itself | `server/ingestion/`, `server/artifact-store.ts`     |
| Append-only audit with actor                                            | Done, verified (durable rows, hash-chained, versioned identity fields; tamper-evident, not tamper-proof)                                                          | `server/audit.ts`, `server/audit-repo.ts`           |
| Disable / revoke skill / revoke binding / stop run                      | Done, verified                                                                                                                                                    | `index.ts`, orchestrator                            |
| Emergency organisation deny                                             | Done, verified                                                                                                                                                    | `/api/emergency/*`                                  |
| Revocation reversible through approval                                  | Done, verified                                                                                                                                                    | `server/reinstatement.ts`                           |
| Human review triggers (assertion, checkout path, repair budget, denial) | Done; verified at unit level                                                                                                                                      | `review-policy.ts`, orchestrator                    |
| Demo fixture and profile                                                | Done                                                                                                                                                              | `pnpm demo:seed`, template, `docs/demo.md`          |
| Dashboards, webhooks (Slack/JSON), bulk rollout, dry run                | Done, verified                                                                                                                                                    | `metrics.ts`, `notify.ts`, `rollout.ts`, `probe.ts` |
| Jira notifications                                                      | **Not built** (generic JSON webhooks can feed it)                                                                                                                 |                                                     |
| Non-OpenCode agent adapters                                             | **Not built**                                                                                                                                                     |                                                     |

## Limits worth knowing

- The enforcement boundary is OpenCode's compiled permissions plus the in-repo plugin. Neither is an OS
  sandbox: a process the agent is allowed to start with `bash` can do whatever that command does.
- The plugin secret and the policy file live in the repository checkout. Agents cannot read or write them
  through governed tools, but a person with filesystem access to the checkout can.
- The Tower stores webhook secrets and the plugin signing key in plain text on its own disk
  (`data/`, mode 0600 for the key). Treat that directory as sensitive.
- `node:sqlite` is still flagged experimental by Node; the store wraps it behind a small interface.
- Cost is not measured: OpenCode does not report token spend through the paths the Tower uses.
- A run that was in flight when the Tower stopped is held for an operator, not restarted.
- Live runtime signals (hook fields, exit codes in the after-hook, delegation ancestry) are documented in
  [run-inspector-runtime.md](run-inspector-runtime.md) and have **not** been re-verified against a live
  model as part of the Run Inspector work; `pnpm verify:inspector` does that when a provider is available.
