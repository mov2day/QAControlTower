# Test review checklist

Work through the diff once per pass. Stop a pass early only when a blocker makes the rest pointless.

## Pass 1: mutation thinking (can it fail?)
For each test, imagine these changes to the product and ask whether the test would notice:

| Imagined defect | A good test fails because |
| --- | --- |
| The action does nothing (button is a no-op, endpoint returns 200 without saving) | It reads the state back and the state did not change |
| An off-by-one in a limit | It checks the value on and just beyond the limit |
| The wrong record is changed | It asserts the specific record and that others are untouched |
| The error path returns success | The negative case asserts the status or message |
| A field is missing from the response | It asserts the body shape, not one field |
| The page renders empty | It asserts content, not just that the page loaded |

If no imagined defect fails the test, record a blocker.

## Pass 2: the diff against the previous version
- Assertions removed or made looser (`toEqual` to `toContain`, exact status to "any 2xx", a schema marker to "any").
- New `skip`, `fixme`, `only`, `@ignore`, retries, or raised timeouts.
- Expected values changed: is there a requirement behind the change, or was it changed to match the product?

## Pass 3: isolation and determinism
- Search for sleeps and fixed timeouts.
- Search for hard-coded ids, emails, hosts and dates.
- Look for state shared between tests: module-level variables, a login reused without a fixture, data created in one test and used in another.
- Check cleanup runs when the test fails.

## Pass 4: coverage against the plan
| Scenario id | Test (file and name) | Asserts the oracle? | Result |
| --- | --- | --- | --- |

List scenarios with no test, and tests with no scenario.

## Framework patterns that hide a missing assertion
- JavaScript and TypeScript: a promise that is not awaited; `expect(x)` with no matcher; `expect(await locator.isVisible()).toBe(true)` evaluated once with no waiting; assertions inside `if`.
- Karate: `match response contains` on a deep object where an exact schema is known; a scenario that only checks `status 200`; `* def` results never matched.
- Maestro and Appium: a flow that ends on a tap with no `assertVisible`; an assertion on text that is also present on the previous screen.
- Any framework: a `try` block whose `catch` swallows the failure; a loop over a list that may be empty.
