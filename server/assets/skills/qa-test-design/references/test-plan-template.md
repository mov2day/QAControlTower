# Test plan template

Keep it as short as the task allows. Drop a section only by writing "not applicable" and why.

```markdown
# Test plan: <feature or change>

## 1. Scope
- In scope: <behaviour>
- Out of scope: <behaviour> - <reason>
- Sources: <requirement, contract or code the expectations come from>

## 2. Risk ranking
| Area | Likelihood | Impact | Score | Depth |
| --- | --- | --- | --- | --- |

## 3. Scenarios
| Id | Traces to | Level | Technique | Preconditions and data | Action | Oracle (expected, observable) |
| --- | --- | --- | --- | --- | --- | --- |
| S1 | AC-1 | API | Boundary | Cart with 99 items | Add one more | 422, message "maximum 99", cart still has 99 |

## 4. Non-functional checks
<accessibility, security negatives, contract, performance - or "not applicable: reason">

## 5. Traceability
| Requirement or risk | Scenarios | Gap |
| --- | --- | --- |

## 6. Test data and environment
- Data: <how each scenario creates and removes its data>
- Accounts and roles: <which, where the credentials come from>
- Environment: <host, feature flags, assumptions>

## 7. Changes
1. `<exact/path/to/file>` - <what is added or changed, which scenarios>

## 8. Verification
- Command: `<the exact allowlisted command>`
- Exit criteria: <for example: all scenarios pass, no flaky result, no new skipped test>

## 9. Not tested and residual risk
- <what is left out, why, and what could go wrong because of it>

## 10. Decisions needed from a person
- <open question or approval>
```

## Checks before you hand it over
- Every scenario has an oracle that a broken product would fail.
- The highest score in section 2 has the most scenarios in section 3.
- Every acceptance criterion appears in section 5.
- Section 7 names real paths under the folder the policy lets the implementer edit.
- Section 8 names a command the Executer is allowed to run.
