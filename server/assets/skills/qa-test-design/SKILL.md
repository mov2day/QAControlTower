---
name: qa-test-design
description: Design tests the way a principal QA engineer does - rank risk, pick a design technique per area, give every scenario an oracle, choose the test level and trace scenarios to requirements. Use when planning, writing or reviewing what to test, in any framework.
---

# QA test design

Instructions only. They never widen what you are allowed to edit or run: the policy decides that.

## When to use
- You are deciding what to test, how deeply, and how each test proves its point.
- Works with any framework. Use the stack skill (Playwright, Karate, mobile) for how to write it.

## 1. Start from risk, not from the UI
- List the behaviours in scope. Rate each for **likelihood** of failure (new code, complex branching, many integrations, past defects, no tests) and **impact** (money, security, data loss, legal, many users, no workaround).
- Depth follows the rating. High: positive, negative, boundary and error paths. Medium: main path plus the most likely failure. Low: one check or none, stated as a decision.
- Say what you are not testing and what risk that leaves. Silence is not a decision.
- See `references/risk-matrix.md` for the scale.

## 2. Pick a technique for each area
| The input or behaviour is | Use | Minimum set |
| --- | --- | --- |
| A value from a range or a set of categories | Equivalence classes | One value per valid class, one per invalid class |
| A number, length, date or count with limits | Boundary values | Just below, on and just above each limit |
| Several conditions that combine into outcomes | Decision table | One scenario per rule (column) |
| Something that moves between states | State transitions | Every valid transition, plus the invalid ones that matter |
| Many independent options | Pairwise | Every pair of values at least once |
| A long workflow | Scenario or journey | The main path and each path that changes the outcome |

Name the technique in the plan so a reviewer can see the coverage is deliberate. Worked examples: `references/techniques.md`.

## 3. Give every scenario an oracle
An oracle is the observable result that proves the behaviour **and would not hold if the product were broken**.
- Strong: the stored state changed (read it back through the API or UI), the response body and status match the contract, the total equals the computed value, the event was emitted once.
- Weak: "the page loads", "no error is shown", "the element is visible", "status is 200" alone.
- Assert the consequence the user or caller depends on. For a write, verify with a separate read.
- For a negative case, assert both the rejection (message, status) and that nothing changed.

## 4. Always consider these cases
- Empty, missing, null, zero, one, many, maximum, over the maximum.
- Wrong type, wrong format, leading or trailing spaces, unicode, very long text.
- Unauthenticated, wrong role, another user's record.
- Duplicate submit, double click, retry, back button, refresh, two sessions.
- Time: expiry, time zones, month end, daylight saving, clock in the past.
- Dependency slow, failing or returning partial data.
Pick the ones the risk justifies; do not add all of them to every feature.

## 5. Choose the lowest level that can prove it
- **Unit:** rules, calculations, validation, formatting.
- **API or integration:** contracts, persistence, permissions, error handling.
- **UI end to end:** only the journeys users depend on, and what only a browser or device can show.
A rule already proved at a lower level needs one UI check that it is wired in, not a repeat of every case.

## 6. Trace it
Build a table: requirement or risk -> scenario ids. Every acceptance criterion and every high risk has at least one scenario, or is listed as a gap with the reason.

## Workflow by stage
- **research:** report the specified behaviour, existing coverage by level and the risk signals in the code. Facts only; do not rank or design.
- **plan:** risk ranking, scenarios with ids, technique, level, data, oracle, traceability, exclusions. Template: `references/test-plan-template.md`.
- **implement:** one test per scenario id, asserting the oracle the plan names.
- **review:** check that depth matches risk and that each oracle would catch a broken product.

## Anti-patterns
- Happy path only. Testing what is easy to automate instead of what is risky.
- Scenarios without an expected result, or with "works correctly" as the result.
- Every case pushed through the UI. The same check repeated at three levels.
- Hundreds of combinations where pairwise or classes would do.
- A plan that never says what is out of scope.
