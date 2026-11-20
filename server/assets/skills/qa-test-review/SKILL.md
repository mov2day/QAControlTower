---
name: qa-test-review
description: Review test code the way a principal QA engineer does - check that every test can fail, asserts the right outcome, is isolated and deterministic, and covers the planned scenarios. Use when verifying or reviewing new or changed tests in any framework.
---

# QA test review

Instructions only. They never widen what you are allowed to edit or run: the policy decides that.

## When to use
- You are verifying or reviewing tests someone else wrote, or checking your own before handing over.
- The question is "can we trust a green result from these tests", not "is the code tidy".

## The central question
For each test: **which defect would make this test fail?** If you cannot name one, the test proves nothing. Then ask the reverse: which likely defect in this behaviour would it miss?

## 1. Can it fail?
Blocking when any of these is true:
- No assertion, or the only assertion is that an action did not throw.
- The assertion is always true: checks a value the test itself set, a constant, `toBeTruthy()` on an object, a locator's existence instead of its state.
- The assertion sits where it may never run: inside a conditional, a `try` with an empty `catch`, a loop over a possibly empty list, a promise that is not awaited.
- The expected value is computed with the same logic as the product, so both are wrong together.
- The test mocks the very thing it claims to test.

## 2. Does it assert the right thing?
- The assertion matches the scenario's oracle in the plan: the outcome a user or caller depends on.
- A write is verified by reading the state back, not only by a success message.
- A negative case asserts the rejection **and** that nothing changed.
- Assertions are specific: exact text, value, status and body shape where they are known. `contains` and regular expressions only where the value truly varies.
- No assertion was deleted, loosened, skipped or wrapped in a retry compared with the previous version. Compare the diff.

## 3. Is it isolated and deterministic?
- Passes alone, in any order and in parallel. No dependence on another test's data or login.
- Creates the data it needs with unique values and cleans it up. Nothing relies on records that happen to exist.
- Waits on conditions. No fixed sleeps. No dependence on the current date, time zone or random values without control.
- Secrets and hosts come from configuration, never from the test file.

## 4. Does it cover the plan?
- Every scenario id in the plan maps to a test; every test maps to a scenario. List the gaps both ways.
- The top risks have their negative and boundary cases, not only the happy path.
- The test is at the level the plan chose. A rule tested only through a long UI flow is a finding.

## 5. Will it be maintainable?
Minor unless it hides one of the above:
- The name states the behaviour. A failure message would tell a reader what broke.
- Arrange, act and assert are easy to tell apart. One behaviour per test.
- Selectors and helpers follow the repository's conventions and the stack skill.
- No copy-pasted blocks that a fixture or a data table would replace.

## Reporting findings
For each finding give: the file and line, what is wrong, the defect it would let through, and the smallest fix. Order by severity:
- **Blocker:** a test that cannot fail, a weakened assertion, a secret in code.
- **Major:** a planned scenario with no test, order dependence, fixed sleeps, missing negative case for a top risk.
- **Minor:** naming, duplication, style.

A quick method for a large diff: `references/review-checklist.md`.

## Workflow by stage
- **verify:** mark a criterion met only when a test asserts it and the results show that test passed.
- **review:** apply sections 1 to 4 to the diff; report minor items without blocking.

## Anti-patterns
- Approving because the run is green. Green tests that cannot fail are worse than no tests.
- Reviewing style and missing that the assertion checks nothing.
- Asking for more tests without naming the risk they would cover.
