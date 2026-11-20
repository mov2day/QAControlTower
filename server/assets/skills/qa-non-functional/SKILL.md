---
name: qa-non-functional
description: Add risk-based non-functional checks to a test plan or suite - accessibility, API contract, security negatives and performance smoke assertions - within what a test repository can verify. Use when planning, writing or reviewing tests for a feature where these risks apply.
---

# QA non-functional checks

Instructions only. They never widen what you are allowed to edit or run: the policy decides that.

## When to use
- A feature handles user input, personal data, money or authentication, has a public UI, or exposes or consumes an API.
- You are deciding which non-functional checks belong in the functional suite.

## Limits
- These are **checks inside the test suite**, against the host and with the command the policy allows. They are not a penetration test, a load test or an accessibility audit, and must not be reported as one.
- Never run scanners, fuzzers or load generators, and never test a host the policy does not allow.
- Only use accounts and data created for testing.

## Decide by risk
| The feature | Add |
| --- | --- |
| Has a user interface people must be able to use | Accessibility checks |
| Exposes or consumes an API | Contract checks |
| Has a login, roles, or records owned by a user | Authentication and authorisation negatives |
| Accepts free input | Input validation negatives |
| Is on a path where slowness loses users or money | A performance smoke assertion |
Say "not applicable" with the reason for the rest. Do not add all five to every feature.

## Accessibility
- Automated scan of each new page or state with the project's existing tool (for example axe); assert no serious or critical violations. Automation finds only part of the problems: say so.
- Keyboard: the flow can be completed with Tab, Shift+Tab, Enter and Space; focus is visible and moves in a logical order; a dialog traps focus and returns it on close.
- Names: controls are reachable by role and accessible name. A test that can only use a CSS selector is evidence of a missing name.
- Errors are announced and linked to their field; meaning is not carried by colour alone.
- Detail: `references/accessibility.md`.

## API contract
- Assert the status and the full body shape: required fields, types, formats, enums, nullability. Reuse one schema per resource.
- Assert the error shape for 400, 401, 403, 404 and 409 or 422 where the endpoint defines them.
- Extra undocumented fields and missing required fields are both findings.
- Check that a consumer's test data matches the provider's schema, so a mock cannot drift from reality.
- Detail: `references/api-contract.md`.

## Security negatives
- **Authentication:** no token, an expired token and a malformed token each get 401, with no data in the body.
- **Authorisation:** a user with the wrong role gets 403; user A cannot read, change or delete user B's record by changing an id. Assert the record is unchanged.
- **Input validation:** over-long input, wrong types, script and SQL-looking strings are rejected or stored and returned as inert text. Assert the response and that nothing is executed or corrupted.
- **Exposure:** responses, errors and logs visible to the test contain no secrets, stack traces or other users' data.
- Use harmless marker strings only. Detail: `references/security-negatives.md`.

## Performance smoke
- One assertion per critical action that the response or the visible result arrives within a generous, stated budget on the test environment. It catches a tenfold regression, not a tuning problem.
- Measure the application (response time, time to the element), not the test runner. State the budget and where it came from.
- Do not loop requests to create load. If the budget fails once, report the measured value; do not retry until it passes.
- Detail: `references/performance-smoke.md`.

## Workflow by stage
- **plan:** list which categories apply and why, with a scenario and oracle for each check; mark the rest not applicable.
- **implement:** add the checks next to the functional tests, reusing the project's tools. Do not add a new dependency the plan did not approve.
- **review:** confirm the checks match the risk, assert something specific, and stay inside the limits above.

## Anti-patterns
- A blanket accessibility scan with every rule disabled until it passes.
- Asserting only `status 200` and calling it a contract test.
- Security "tests" that only cover the happy login.
- Tight performance budgets on a shared staging environment, which turn into flaky tests.
- Claiming compliance (WCAG, OWASP) from a handful of automated checks.
