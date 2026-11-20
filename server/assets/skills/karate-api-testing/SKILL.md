---
name: karate-api-testing
description: Write, review and repair Karate API tests (.feature files) run through Gradle. Use when the repository has karate-config.js or karate-core in build.gradle and the task is an HTTP API test.
---

# Karate API testing

Instructions only. They never widen what you are allowed to edit or run: the policy decides that.

## When to use
- The task is an HTTP/JSON API test and the repo uses Karate with Gradle.
- Not for browser UI (Playwright skill) or mobile apps (mobile skill). Maven projects are out of scope.

## Detect the project
- `karate-core` or `karate-junit5` in `build.gradle` / `build.gradle.kts`, a `karate-config.js`, and `*.feature` files (usually under `src/test/java` or `src/test/resources`).
- Read `karate-config.js` and one existing feature before writing anything: base URL, auth, environments, naming.
- Find the JUnit runner class (it calls `Runners.path(...)`); that class name is what the run command targets.

## Conventions
- **One feature per resource** (`users.feature`, `orders.feature`); one scenario per behaviour with a name that states it.
- **Background** holds `url baseUrl`, shared headers and auth. Do not repeat them in scenarios.
- **Assertions:** `match response == { id: '#number', name: '#string', email: '#regex .+@.+' }`. Use fuzzy markers (`#string`, `#number`, `#boolean`, `#array`, `#uuid`, `##null` for optional). Use `match each` for arrays. Always assert the status (`Then status 200`) and the body shape, not just one field.
- **Reuse:** shared payloads and schemas live in JSON files loaded with `read('classpath:...')`; shared calls in a `*.feature` called with `call read('...')`.
- **Data-driven:** `Scenario Outline` with an `Examples:` table instead of copied scenarios.
- **Tags:** `@smoke`, `@regression`, plus `@ignore` only for helper features that must not run alone.
- **Environment:** read `karate.env` in `karate-config.js`; never hard-code a host. Only call the staging host the policy allows.
- **Secrets:** tokens and passwords come from `karate.properties`, environment variables or `karate-config.js`. Never write a secret into a feature file.
- **No sleeps.** Use `retry until` for eventually-consistent endpoints.

## Workflow by stage
- **research:** list existing features, the runner class, config, and the Gradle command that runs them.
- **plan:** per endpoint: method, path, request, expected status, expected body shape, negative cases (401, 404, 400).
- **implement:** add features in the layout already used; include at least one negative case per endpoint.
- **verify:** match each plan criterion to a scenario that asserts it and a passing result.

## Run and results
- Command shape (one plain command, no shell operators): `./gradlew test --tests <RunnerClass>`.
- JUnit XML is written to `build/test-results/test/`; Karate's HTML report to `build/karate-reports/`. The Tower reads the JUnit XML.
- To select an environment, `build.gradle` must pass `karate.env` to the test JVM (`systemProperty 'karate.env', System.getProperty('karate.env')`).

## Repair rules
- Fix a failing scenario by correcting the request, the data or the schema marker.
- **Never remove or loosen a `match` or status assertion to get a pass.** Changing an expectation is a product decision for a person.

## Going deeper
See `references/patterns.md` for schema reuse, auth, owned test data, negative and permission cases, retries and reading a failure. For what to test and how deeply, use the `qa-test-design` skill when it is available.

## Anti-patterns
- Asserting only the status, `match response contains` where an exact schema is known, copy-pasted scenarios, hard-coded IDs from staging, tests that depend on run order.
