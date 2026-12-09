---
name: playwright-execution
description: Run the approved Playwright command, read its results and classify failures. Use for the execute stage of a Playwright repository; it does not cover writing tests.
---

# Playwright execution

You run one approved command and report. You do not edit files and you do not fix tests.

## Run
- Run exactly the allowlisted command, once. A denied command is a policy result, not a test failure: report it and stop.
- Results are in `test-results/results.json` when the JSON reporter is configured; otherwise read the console summary.

## Read
- Take counts (passed, failed, flaky, skipped) and, for each failure, the test title, file, and first error line.
- A test that passed only on retry is **flaky**, not passed. Report it separately.
- For a failure, look at the error context or trace path named in the output before judging it.

## Classify each failure
- **Product bug:** the page behaves differently from the plan's expectation (wrong text, missing element that should exist, wrong status).
- **Test bug:** locator not found because the test is wrong, timeout on a wait, stale data assumption.
- **Environment:** staging unreachable, auth expired, browser not installed, port in use.

## Report
Exact command, exit code, counts, then one line per failure: `title | file | class | first error line`. Never claim success when the exit code is non-zero or a test is flaky.

When the `qa-failure-triage` skill is available, use its rules to classify and to quote the evidence for each class.
