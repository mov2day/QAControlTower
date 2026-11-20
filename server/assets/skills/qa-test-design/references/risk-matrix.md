# Risk matrix

Rate each behaviour in scope. Risk = likelihood x impact.

## Likelihood of failure
| Score | Signals |
| --- | --- |
| 3 High | New or heavily changed code, complex branching, several integrations, a history of defects, no existing tests |
| 2 Medium | Modified code with some tests, one integration, moderate logic |
| 1 Low | Stable, simple, well-tested code that this change does not touch |

## Impact of failure
| Score | Signals |
| --- | --- |
| 3 High | Money lost or miscounted, security or privacy breach, data loss or corruption, legal exposure, most users blocked, no workaround |
| 2 Medium | A main feature degraded, a workaround exists, a subset of users affected |
| 1 Low | Cosmetic, rare path, easy workaround |

## Depth by score
| Score | Depth |
| --- | --- |
| 6 to 9 | Positive, negative, boundary and error-handling scenarios; non-functional checks where relevant; verify at the lowest level and once end to end |
| 3 to 4 | Main path and the most likely failure |
| 1 to 2 | One smoke check, or none with the reason stated |

## How to present it in a plan
| Area | Likelihood | Impact | Score | Depth | Scenarios |
| --- | --- | --- | --- | --- | --- |
| Apply discount code | 3 (new rule engine) | 3 (wrong charge) | 9 | Full | S1 to S7 |
| Cart badge count | 1 | 1 | 1 | Smoke | S8 |

Give the reason for each rating in a few words. A rating without a reason cannot be reviewed.
