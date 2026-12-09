---
name: playwright-testing
description: Write, review and repair Playwright (@playwright/test) end-to-end tests with stable locators, fixtures, role-based auth, seeded data, network control and web-first assertions. Use when the repository has playwright.config.* or the task is a browser UI test.
---

# Playwright testing

Instructions only. They never widen what you are allowed to edit or run: the policy decides that.

## When to use
- The task is a browser test and the repo uses (or should use) `@playwright/test`.
- Not for API-only checks (use the Karate skill) or native mobile apps (use the mobile skill).

## Detect the project
- Read `playwright.config.*` first: `testDir`, `baseURL`, `projects`, `reporter`, `use` (trace, screenshot), `testIdAttribute`. Then read `tests/` for existing fixtures, page or component objects, helpers and tag conventions, and reuse them before writing new ones.
- No config or no `@playwright/test`: the plan must list the scaffold (`references/scaffold.md`) and the dependency install as separate steps. Do not invent paths the policy blocks; report the gap.

## Look before you locate
Do not guess locators from source alone. If a browser MCP reader (an agent named `mcp-...` for Playwright) is available, ask it for the accessibility snapshot of each page and state you will touch: roles with names, test ids, routes, and the network calls an action makes. Cite that evidence next to each locator in the plan. Without a reader, derive locators from the UI source and mark them `unverified` in your report so the first run is read as a locator check.

## Conventions
- **Locators, in order:** `getByRole` (with `name`), `getByLabel`, `getByPlaceholder`, `getByText`, `getByTestId`. CSS or XPath only when nothing fits, with a comment saying why. Scope with `locator.filter` or a parent `getByRole('row', {name})`, never `.nth()` on a list.
- **Assertions:** web-first (`toBeVisible`, `toHaveText`, `toHaveURL`, `toHaveCount`). Assert the outcome (saved row, changed total, server state read back), not that a click happened. Never `expect(await x.isVisible()).toBe(true)`.
- **No fixed waits.** `waitForTimeout` is forbidden. Wait on a locator state, `waitForResponse`, `expect.poll` or `toPass`.
- **One behaviour per test**, named for it; wrap long flows in `test.step`. No test depends on another.
- **Structure, fixtures first:** put setup in `test.extend` fixtures (a logged-in role, seeded data, an object per page or widget). Component objects for reusable widgets (data grid, filter builder, dialog, board); thin flow objects otherwise. Objects hold locators and actions, never assertions.
- **Auth:** one `storageState` per role created in a setup project by API login, selected with `test.use` per describe. Sign-in tests start with no state. Details in `references/fixtures-and-data.md`.
- **Data:** create what a test needs through the app's API or reset/seed endpoint with unique values, and clean it up. Never rely on records that already exist.
- **Variety:** turn the plan's equivalence classes and boundaries into data-driven tests (`for (const c of cases) test(...)`), and cover the states a user hits: empty, error, slow, forbidden, and each role that differs.
- **Tags:** `@smoke` for the few tests that prove the app is alive, `@regression` for the rest, plus a feature tag; run with `--grep`.
- **Secrets:** read credentials from environment variables or the project's documented demo accounts. Never write a real token or card number.
- Use `baseURL` from config; never hard-code a host.

## Workflow by stage
- **research:** find existing tests, fixtures, objects, the run command, seed or reset endpoints and the roles. Report facts with file paths.
- **plan:** each scenario is behaviour + role + data + network or state + the assertion that proves it, with the technique that produced it.
- **implement:** follow the plan, match layout and naming in `testDir`, reuse fixtures. Before finishing, re-read each test as if the product had a bug: would it still pass?
- **verify:** check each plan criterion against a passing test, not against the code.

## Repair rules
- Fix a failing test by correcting the locator, wait, fixture or data.
- **Never delete, skip, loosen or weaken an assertion to pass.** An assertion change is a product decision for a person.
- Never add `test.skip`, `test.fixme` or per-test `retries` to hide a failure. Config-level `retries` only where project policy sets them, and a pass on retry is reported as flaky.

## Reporting contract
Cite the exact command, exit code, counts (passed, failed, flaky, skipped) and the title and error of each failure. The Tower reads the JSON reporter: `['json', { outputFile: 'test-results/results.json' }]`. Keep traces and screenshots on failure (`references/scaffold.md`).

## Anti-patterns
Fixed sleeps, `networkidle` as the only wait, layout selectors (`div > div:nth-child(3)`), shared mutable state, UI login in every test, hard-coded ids, text that changes per run, tests that pass on a blank page, one giant spec for a whole feature.

References: `references/locators.md` (locator table), `references/patterns.md` (waiting, stubs, isolation, diagnosis), `references/scaffold.md` (config, setup project, folders), `references/fixtures-and-data.md` (roles, seeding, factories, objects), `references/hard-widgets.md` (grid, drag and drop, upload, live updates, async jobs, clock). Use the `qa-test-design` skill for what to test and how deeply.
