# Flaky tests: causes, signals and fixes

| Cause | Signal in the evidence | Fix |
| --- | --- | --- |
| Race with the application | Fails at an assertion right after an action; passes when slowed down; trace shows the request still pending | Wait for the specific response, element state or URL before asserting |
| Fixed sleep | A `sleep`/`waitForTimeout` near the failure; fails on slow machines | Replace with a condition-based wait |
| Shared or leftover data | Fails only in a full run or in parallel; "already exists", unexpected count | Each test creates unique data and cleans it up |
| Order dependence | Passes alone, fails in the suite, or the reverse | Remove the dependency; set up state in the test or a fixture |
| Time and date | Fails near midnight, month end or in another time zone | Control the clock or compute expectations from the same source |
| Random input | Different failure each run; no seed in the output | Fix the seed, or log it and make the data deterministic |
| Animation or late rendering | Click lands on the wrong element; "element intercepts pointer events" | Wait for the stable state; disable animations in test config |
| Unstable dependency | Timeouts or 5xx from a third party | Stub it at the boundary, or classify as environment |
| Resource limits | Only on CI; out of memory, slow start | Environment finding; report worker count and limits |
| Real race in the product | Reproducible by repeating the same user action quickly; server log shows conflicting writes | Product defect: write a defect report |

## How to confirm
1. Run the test alone, then in the suite, then repeated (if the policy allows the command). Note which combinations fail.
2. Compare a passing and a failing trace or log at the first point where they differ.
3. Name what the test raced against. If you cannot, report it as unclassified with what you tried.

## What not to do
- Add retries, raise the global timeout or mark the test as skipped.
- Report it as passed because the last attempt was green.
- Call it flaky when it fails every time: that is a failing test.
