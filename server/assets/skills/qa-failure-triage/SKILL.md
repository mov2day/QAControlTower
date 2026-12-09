---
name: qa-failure-triage
description: Triage failing and flaky tests from evidence - classify each failure as product, test or environment, find the root cause, and write defect reports with severity. Use when reading test results, repairing a failing test or deciding whether a failure is a real bug.
---

# QA failure triage

Instructions only. They never widen what you are allowed to edit or run: the policy decides that.

## When to use
- A test run has failures, flaky results or zero tests, and someone must say what each one means.
- You are repairing a test and must decide whether the test or the product is wrong.

## 1. Read the evidence before judging
For each failure collect, in this order:
1. The **first** error and its message. Later errors are usually consequences.
2. Expected and actual values, the failing step, file and line.
3. What the run produced: trace, screenshot, response body, server log line, JUnit or JSON report.
4. Scope: one test, one file, or everything. Many failures with one cause are one finding.
5. History, when available: did it pass before, and what changed since.
Quote the line that supports your conclusion. A classification without evidence is a guess.

## 2. Classify
| Class | Typical evidence | Who acts |
| --- | --- | --- |
| **Product** | The application returned a wrong value, status, text or state; a crash or 5xx; an element that should exist is absent from a correctly loaded page; the expectation comes from a requirement | A person decides; write a defect report |
| **Test** | Locator matches nothing or several elements on a correct page; wrong or stale test data; assertion contradicts the requirement; missing wait; depends on another test | Fix the test, never the assertion's intent |
| **Environment** | Connection refused, DNS, timeout before any response, 401 or 403 from expired credentials, browser, driver or device missing, port in use, disk full | Report and stop; do not retry to get a pass |
| **Unclassified** | The output does not settle it | Say what evidence would: a trace, a rerun in isolation, a log |

Decision order: did the test reach the application? If not, environment. Did the application do what the requirement says? If not, product. Otherwise test.

A timeout is a symptom, not a class: find out what never happened (no response, no element, no navigation).

## 3. Flaky tests
A test that passes only on retry, or fails without a code change, is **flaky**. Report it separately and never count it as passed. Common causes and their signals: `references/flaky-causes.md`.
- Do not fix flakiness with retries, longer timeouts or sleeps. Find what the test raced against.
- A flaky product (a real race in the application) is a product defect.

## 4. Root cause, not symptom
Ask "why" until you reach something that can be changed: `expected 3 items, got 2` -> the second add was sent before the first finished -> the test did not wait for the add response. State the cause, the evidence and the smallest fix.

## 5. Defect reports
Write one for every product failure. Template and severity scale: `references/defect-report.md`. The essentials:
- **Title:** what is wrong, where, under what condition. Not "test X failed".
- **Steps** a person can follow without the test code, with the exact data.
- **Expected** (with the source of the expectation) and **actual**.
- **Severity** from user impact; **evidence** paths and quoted lines.
- One defect per report. Several tests failing for one cause share one report.

## Workflow by stage
- **execute:** counts, then one line per failure with class and evidence. No fixes.
- **implement (repair):** fix test defects only. If the product is wrong, keep the assertion and report it.
- **verify:** check each class against the output, write the defect reports, state what is unexplained.
- **review:** reject a class with no quoted evidence, and any "fixed" test whose assertion got weaker.

## Anti-patterns
- "Probably flaky" with no evidence. Rerunning until green. Calling a product bug an environment issue because staging is "always like that".
- Loosening, skipping or deleting the assertion that found the problem.
- Reporting "0 failed" when the build broke and no test ran.
- One defect report per failing test when they share a cause.
