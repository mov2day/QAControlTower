---
name: playwright-testing
description: Write, review and repair Playwright (@playwright/test) end-to-end tests with stable locators, web-first assertions and no fixed waits. Use when the repository has playwright.config.* or the task is a browser UI test.
---

# Playwright testing

Instructions only. They never widen what you are allowed to edit or run: the policy decides that.

## When to use
- The task is a browser test and the repo uses `@playwright/test`.
- Not for API-only checks (use the Karate skill) or native mobile apps (use the mobile skill).

## Detect the project
- `playwright.config.ts|js|mjs` and `@playwright/test` in `package.json`.
- Read the config first: `testDir`, `baseURL`, `projects`, `reporter`, `use.trace`. Write tests where the policy allows, inside `testDir`.

## Conventions
- **Locators, in order:** `getByRole` (with `name`), `getByLabel`, `getByPlaceholder`, `getByText`, `getByTestId`. CSS or XPath only when nothing above fits, and say why in a comment.
- **Assertions:** web-first (`await expect(locator).toBeVisible()`, `toHaveText`, `toHaveURL`). Never `expect(await locator.isVisible()).toBe(true)`.
- **No fixed waits.** `page.waitForTimeout` is forbidden. Wait on a locator state, a response (`page.waitForResponse`) or a URL.
- **One behaviour per test**, named for the behaviour: `removes an item from the cart`. No test may depend on another test's state.
- **Setup:** use fixtures and `test.beforeEach` for navigation and data; use `storageState` for login instead of logging in through the UI in every test.
- **Data:** create the data a test needs through an API or fixture and clean it up. Never rely on records that already exist on staging.
- **Page objects** only for flows used by three or more tests. Keep them thin: locators and actions, no assertions.
- **Secrets:** read credentials from environment variables. Never write a password, token or real card number into a test.
- Use `base URL` from config; never hard-code a host.

## Workflow by stage
- **research:** find the existing tests, fixtures, page objects and the run command. Report facts.
- **plan:** list each scenario as behaviour + data + the assertion that proves it.
- **implement:** follow the plan, match the file layout and naming already in `testDir`.
- **verify:** check each plan criterion against a passing test, not against the code.

## Repair rules
- Fix a failing test by correcting the locator, the wait or the data.
- **Never delete, skip, loosen or weaken an assertion to make a test pass.** An assertion change is a product decision and needs a person.
- Never add `test.skip`, `test.fixme` or `retries` to hide a failure.

## Reporting contract
For every test run, cite: the exact command, exit code, counts (passed, failed, flaky, skipped) and the title and error of each failure. The Tower reads Playwright's JSON reporter, so the config should include `['json', { outputFile: 'test-results/results.json' }]`.

## Anti-patterns
- Fixed sleeps, `networkidle` as the only wait, selectors tied to layout (`div > div:nth-child(3)`), shared mutable state, asserting on text that changes per run, tests that pass when the page is blank.

See `references/locators.md` for the locator choice table and `references/patterns.md` for auth state, data fixtures, waiting, network stubs, parallel isolation and failure diagnosis. For what to test and how deeply, use the `qa-test-design` skill when it is available.
