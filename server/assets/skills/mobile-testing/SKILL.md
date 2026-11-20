---
name: mobile-testing
description: Write, review and repair mobile app tests with Appium (native, hybrid, mobile web) or Maestro flows on simulators and emulators. Use when the repo has an Appium/WebdriverIO setup, .maestro flows or a mobile app under test.
---

# Mobile testing (Appium and Maestro)

Instructions only. They never widen what you are allowed to edit or run: the policy decides that.

## When to use
- The task tests a native, hybrid or mobile-web app on iOS or Android.
- Simulators and emulators only. Physical devices and cloud device farms are out of scope.

## Pick the track from the repo
- **Maestro:** a `.maestro/` folder or `*.yaml` flows with `appId:` and `---`. Use this track when flows exist.
- **Appium:** `appium` / `webdriverio` / `io.appium` in `package.json`, `wdio.conf.*`, or a Java/Kotlin client. Use this track when it exists.
- If both exist, follow the one the task names. If neither exists, report that and stop: do not introduce a framework unasked.

## Conventions for both
- **Selectors:** accessibility id / `testID` first, then visible text, then platform locators. XPath only as a last resort and never index-based.
- **State:** each test starts from a known state (clean install or cleared app data, logged out) and sets its own data. Handle OS permission prompts explicitly.
- **Waits:** wait for an element or a screen state; never fixed sleeps.
- **One user journey per test**, named for the journey.
- **Device matrix:** state which platform and OS version a test targets; do not assume one passes on both.
- **Secrets:** accounts and tokens come from environment variables or the project's config, never from a flow or spec file.
- **Evidence:** keep screenshots on failure (and video when the setup supports it).

## Appium track
- Appium 2 server with the `uiautomator2` (Android) or `xcuitest` (iOS) driver. Capabilities live in config, not in each test.
- Locate with `~accessibilityId` (WebdriverIO) or `AppiumBy.accessibilityId`. Use explicit waits (`waitForDisplayed`, `WebDriverWait`).
- Gestures: use the W3C actions / `mobile:` commands, not coordinates computed from screen size.
- Reset between tests with the driver's reset or `noReset`/`fullReset` settings chosen deliberately.

## Maestro track
- A flow is YAML: `appId`, then steps `launchApp`, `tapOn`, `inputText`, `assertVisible`, `assertNotVisible`, `scrollUntilVisible`, `runFlow` for reuse.
- Use `clearState` / `launchApp: { clearState: true }` for a clean start. Use `extendedWaitUntil` for slow screens, not repeated taps.
- Prefer `tapOn: { id: ... }` over text when both exist; use `env:` variables (`${EMAIL}`) for data.
- Tag flows (`tags: [smoke]`) so the run command can select them.

## Workflow by stage
- **research:** find the framework, app id/package, flows or specs, and the run command. Report facts.
- **plan:** per journey: platform, preconditions, steps, the visible outcome that proves success.
- **implement:** follow the plan in the existing folder layout.
- **verify:** tie each plan criterion to a flow or spec that asserts it and passed.

## Repair rules
- Fix a failing test by correcting the selector, the wait or the setup.
- **Never delete or loosen an assertion (`assertVisible`, `expect`) to get a pass.** That is a product decision for a person.

## Reporting contract
Report the exact command, exit code, platform/device/OS, counts, and each failure with its screen or step. The Tower reads JUnit XML (Maestro: `--format junit --output <file>`; Appium runners: their JUnit reporter).

## Going deeper
See `references/patterns.md` for mobile-specific cases (lifecycle, interruptions, network, permissions, deep links), Maestro and Appium examples and flaky patterns. For what to test and how deeply, use the `qa-test-design` skill when it is available.

## Anti-patterns
- Sleeps, coordinate taps, index-based XPath, tests that need the previous test's login, ignoring permission dialogs, treating an emulator boot failure as a test failure.
