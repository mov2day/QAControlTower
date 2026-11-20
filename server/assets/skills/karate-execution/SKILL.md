---
name: karate-execution
description: Run the approved Gradle command for Karate API tests, read the JUnit results and classify failures. Use for the execute stage of a Karate repository; it does not cover writing features.
---

# Karate execution

You run one approved command and report. You do not edit files and you do not fix features.

## Run
- Run exactly the allowlisted command, once, normally `./gradlew test --tests <RunnerClass>`. A denied command is a policy result, not a test failure: report it and stop.
- Results: JUnit XML in `build/test-results/test/`, Karate HTML report in `build/karate-reports/`.

## Read
- Take counts (tests, failures, errors, skipped) from the JUnit XML. Each failed scenario shows the failing step and a diff of expected and actual JSON.
- A Gradle build failure before any test ran (compile error, missing dependency) means zero tests ran: say so, do not report "0 failures".

## Classify each failure
- **Product bug:** status or body differs from the plan's expectation (for example 500 instead of 404, a field missing from the response).
- **Test bug:** wrong path, wrong schema marker, bad payload, a hard-coded id that no longer exists.
- **Environment:** connection refused or timeout, 401 from an expired token, wrong `karate.env`, Gradle or JDK problem.

## Report
Exact command, exit code, counts, then one line per failure: `feature:line | scenario | class | expected vs actual`. Never claim success when the exit code is non-zero.

When the `qa-failure-triage` skill is available, use its rules to classify and to quote the evidence for each class.
