# Security negative tests

Functional tests that prove the application refuses what it should. They run against the allowed test host with test accounts, use harmless marker values and never try to damage, exfiltrate or overload anything.

## Authentication
| Scenario | Oracle |
| --- | --- |
| No credentials on a protected endpoint or page | 401, or redirect to sign-in; no protected data in the body |
| Expired token or session | 401; the user is asked to sign in again |
| Malformed or tampered token | 401; not a 500 |
| Signed out, then reuse the old token | 401 |
| Wrong password | Generic message that does not reveal whether the account exists |
| Repeated wrong passwords | Lockout or throttling as specified; assert once, do not hammer |

## Authorisation
| Scenario | Oracle |
| --- | --- |
| A lower role calls an admin action | 403; the action did not happen (read the state back) |
| User A requests user B's record by id | 403 or 404; no data from B in the body |
| User A updates or deletes user B's record | 403 or 404; B's record is unchanged |
| A UI control is hidden for a role | The endpoint behind it also refuses that role |
| A list endpoint | Returns only the caller's records; assert none belong to another test user |

Create both users in the test. Never use a real person's account.

## Input validation
Use inert marker strings and assert they are rejected or treated as plain text.

| Input | Oracle |
| --- | --- |
| `<b>qa-marker</b>` in a text field | Stored and displayed as literal text; the page contains no `b` element with that content |
| `' OR '1'='1` in a search or login field | Normal "no results" or "invalid" response; not a 500; no extra records |
| Text far over the limit | 400 or 422 with a clear message; nothing stored |
| Wrong type (text for a number, an object for a string) | 400 or 422; not a 500 |
| Negative, zero or huge numbers for quantity or amount | Rejected as specified; totals unchanged |
| Missing required fields, unknown extra fields | Rejected or ignored as documented |
| A file of the wrong type or over the size limit | Rejected; nothing stored |

## Exposure
- Error responses contain no stack trace, SQL, file path or framework version.
- Responses contain no password hashes, tokens or other users' personal data.
- Sensitive values are not placed in URLs.
- Session cookies have `HttpOnly` and `Secure`, and a suitable `SameSite`.

## State-changing requests
- A state-changing request without the anti-forgery token (when the application uses one) is refused.
- Replaying a one-time action (payment confirmation, password reset link) is refused the second time.

## Out of scope for a test suite
Scanning, fuzzing, brute force, denial of service, attacking third-party services, and anything against a host the policy does not allow. If the risk calls for these, record it as a recommendation for a security review.

## Reporting
A refused request that returns 500 instead of 4xx is a finding even though the request was refused. Report each failed negative as a defect with severity based on what an attacker would gain.
