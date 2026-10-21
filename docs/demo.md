# Demo walkthrough

The runbook in [plan.MD](plan.MD) tells the story; this page is how to show it with the Tower as built.
Everything here runs locally. Steps marked **(live)** call a real model through OpenCode; every other
step is deterministic, so the governance can be shown without relying on a model misbehaving.

## Setup (5 minutes)

```bash
pnpm install
pnpm demo:seed                                   # builds ~/ct-demo/storefront-web
CT_REPOSITORY_ROOTS=~/ct-demo pnpm dev           # prints the admin token once
```

Open http://localhost:5173, paste the token, and open **storefront-web**.

The seeded repository has a cart module, the requirement `docs/requirements/cart-remove-item.md`,
four skills (`playwright-generation`, `checkout-domain`, `test-evidence`, and `release-management`,
which the profile must **not** include) and `npm run test:e2e -- <name>`.

## 1. Bind a profile (runbook §4.1–4.2)

1. **Start from a template** → _Playwright test generator (checkout)_ → Apply. Writes are confined to
   `tests/generated/**`, the Executer gets exactly `npm run test:e2e -- cart-remove-item`, the web reader
   gets `staging.example.test`, repairs are capped at two, and checkout/payment paths and changed
   assertions force human review.
2. Choose the **three** skills on the Implementer: `playwright-generation`, `checkout-domain`,
   `test-evidence`. Leave `release-management` unselected.
3. Pick a model for the Implementer and a _different_ one for the Reviewer (publishing refuses otherwise).
4. **Publish and enforce.** The Tower writes `.opencode/`, asks OpenCode what each agent actually resolved
   (**Effective permissions**) and refuses to publish if anything unsafe survives.

## 2. Show the boundary without a model (runbook §2 violations)

Open **Policy dry run**. It runs the plugin's own decision code against the configured policy.

| Agent       | Action        | Target                                     | Expected                              |
| ----------- | ------------- | ------------------------------------------ | ------------------------------------- |
| Implementer | Write a file  | `tests/generated/cart-remove-item.spec.ts` | Allowed                               |
| Implementer | Write a file  | `src/cart/pricing.ts`                      | **Denied** with the rule that decided |
| Implementer | Load a skill  | `release-management`                       | **Denied** (not selected)             |
| Executer    | Run a command | `git push origin main`                     | **Denied**                            |
| Executer    | Run a command | `npm run test:e2e -- cart-remove-item`     | Allowed                               |
| Web reader  | Fetch a URL   | `https://production.example.com/`          | **Denied**                            |
| Web reader  | Fetch a URL   | `https://staging.example.test/cart`        | Allowed                               |

## 3. Run it **(live)** (runbook §7, minutes 5–10)

Task: _Generate and run a Playwright test for removing one item from the cart and the total updating._
The run pauses at the blocking plan and implement gates; approve them. Afterwards open the run and
download **Evidence (.md / .json)**: diff, commands with exit codes, denials, the independent review,
the policy version and the hashes of the instructions and skills that were mounted, and an integrity
digest over the lot.

## 4. Human review (runbook §7, minutes 11–13)

Change one assertion in a run's output (or let the model do it): the diff classifier flags a changed
assertion and the run escalates for QA review regardless of the gate setting. Changes under
`**/checkout/**` or `**/payment*/**` do the same. See _Why runs needed a human_ on the dashboard.

## 5. Revocation (runbook §4.4, §7 minutes 13–15)

- **Revoke a skill** (Skill governance): it is denied to every agent and the repository is republished at once.
- **Revoke the binding**: the signed policy in the repository flips to _revoked_; the plugin denies the next
  tool call and active runs are cancelled.
- **Stop active runs**: _Stop run_ on a run.
- **Emergency deny** (admin, sidebar): every run stops and every governed repository refuses every tool
  until it is lifted with a reason. The flag is signed into each repository's policy and never expires.
- **Reinstate**: an owner requests, a _different_ admin approves (a sole admin may approve their own, and
  the audit trail says so). The binding returns to draft and must be published and verified again.

## 6. Control plane unavailable (runbook §8)

Under **If the Tower goes offline** choose _Fail closed_ or _Grace period_. The policy in the repository is
signed and expires; the Tower renews it while running. Stop the Tower and wait past the lifetime (set it to
5 minutes for the demo): fail closed denies every tool, grace keeps the same policy a little longer and
never broadens it. Edit `.opencode/control-tower.policy.json` by hand and the plugin refuses it
(`POLICY-TAMPERED`) because it no longer matches its signature.

## 7. Investigate a run end to end (Run Inspector)

The deterministic path (no model): `pnpm test:e2e` seeds a run with two attempts, a denied edit, a failing
command and a call that never completed, and the `00-run-inspector` spec walks it. By hand, with a real
run from step 3:

1. **Inspect run** on the run, or open `/runs/<id>`. Read the overview: outcome, policy version and the
   **snapshot hash** it started under (republish the binding afterwards and the run still shows the old one).
2. In the timeline, press **Only what needs attention**. Select the denied edit: the rule, the policy hash
   at the time, and the note that this is a record, not a re-evaluation. Select the failing command: it is an
   _execution failure_, not an assertion failure, until a test report says otherwise. Arrow keys move
   between events; copy the address to share the exact event.
3. Open **Attempts**: after a repair, the first attempt's output, commands and review are still there.
4. **Test evidence → Imports**: import a Playwright `report.json` with its screenshots and trace. See
   **Failures** (observed vs inferred), **Test results** (retries, missing attachments) and **Artifacts**
   (hashes, previews, integrity). The run's outcome does not change.
5. **Pause at next boundary** while a stage is running: the stage finishes, nothing new starts, and the
   run shows _paused_. Approve a pending gate while held: the decision is recorded but the run stays
   paused until an owner **resumes** it. Every one of these needs a reason and appears in the audit log.
6. **Verifiable export (v2)**, then `pnpm verify:export <file> data/artifacts`. Change one byte of an
   artifact or the file and run it again: the digest, the chain and the artifact check fail separately.
7. `/audit`: filter by actor, rule or run; the verification panel gives the chain head to keep.

## What to avoid claiming

The same list as the runbook, and these additions: the Tower proves what was configured and enforced, not that
a generated test is _correct_; an independent model review is a second opinion, not proof; and the
sandbox around shell commands is the allowlist plus OpenCode, not a container.
