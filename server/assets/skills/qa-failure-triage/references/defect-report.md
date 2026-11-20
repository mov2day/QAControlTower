# Defect report

## Template

```markdown
### <What is wrong> when <condition> on <where>

- Severity: <critical | major | minor> - <user impact in one sentence>
- Found by: <test name and file, command>
- Environment: <host, build or commit, browser or device and OS>
- Reproducibility: <always | n of m runs>

**Steps to reproduce**
1. <precondition and exact data>
2. <action>
3. <action>

**Expected:** <result> (source: <requirement, contract or plan scenario id>)
**Actual:** <result, with the exact message, status or value>

**Evidence**
- <path to trace, screenshot or report>
- `<quoted error or response line>`

**Suspected cause (optional):** <only if the evidence supports it; say it is a hypothesis>
**Scope:** <other tests or features with the same failure>
```

## Example

```markdown
### Cart total ignores the discount when the code is applied after a quantity change

- Severity: major - customers are charged the undiscounted price; workaround is to re-apply the code
- Found by: `applies discount to updated quantity` in tests/generated/cart-discount.spec.ts
- Environment: staging.example.test, commit 4f2a9c1, Chromium 126
- Reproducibility: always (3 of 3)

**Steps to reproduce**
1. Sign in as a standard customer with an empty cart.
2. Add "Blue Mug" (12.00), set quantity to 2.
3. Apply code SAVE10.

**Expected:** total 21.60 (source: AC-3, 10% off the cart subtotal)
**Actual:** total 24.00; the response of POST /api/cart/discount shows `"discount": 0`

**Evidence**
- test-results/cart-discount-chromium/trace.zip
- `Expected: "21.60" Received: "24.00"`
```

## Severity
| Level | Meaning |
| --- | --- |
| Critical | Money, security, privacy or data loss; a main journey is blocked for most users; no workaround |
| Major | An important function is wrong or unavailable; a workaround exists or only some users are affected |
| Minor | Cosmetic or rare; little effect on completing the task |

Severity is impact on users. Priority (how soon to fix) is a decision for the team; do not set it.

## Quality checks
- A person can reproduce it from the steps without reading the test.
- The title would let someone find it in a search six months from now.
- Expected names its source. Actual quotes real output.
- It says what is known, not what is assumed.
