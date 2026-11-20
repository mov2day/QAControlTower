# Plan: built-in test-automation skills (Playwright, Karate, Mobile)

Status: implemented 2026-11-06 (uncommitted). Seeding, six skills, detection, import/fork, three templates, API and UI, tests. Not yet done: Run Inspector "skill used" marker, evidence `builtIn`/version fields, README section, live per-runtime run.

## 1. What already exists (so we build on it, not around it)

| Piece             | Where                                                                         | Relevance                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Skill model       | `SkillRef`, `AgentConfig.skills[]` in `src/types.ts`                          | Agents already list skill ids; everything not selected is denied.                                                               |
| Discovery         | `server/discovery.ts` (`discoverSkills`)                                      | Reads `SKILL.md` frontmatter (`name` == folder, `description`) from repo, global and `tower-catalog` sources. Hashes content.   |
| Install / unmount | `installSkillsAt`, `unmountSkillsAt` in `server/runtime/policy-file.ts`       | Copies `tower-catalog` skills into `.claude/skills` or `.codex/skills` (and OpenCode's dir) on deploy. Revocation removes them. |
| Drift + evidence  | `skillDrift` (`instructions.ts`), `evidence.ts`                               | Deployed skill hashes are recorded; changed or missing skills are flagged.                                                      |
| Runtime wiring    | `claude-code/compile.ts`, `launch-plan.ts`, `codex/materializer.ts`           | `Skill` tool is allowed only when the agent has skills; skill calls go through the policy probe (`tools.ts`).                   |
| Pipeline          | `STAGES` = research, plan, implement, execute, verify; agents in `catalog.ts` | Natural attachment points for skills.                                                                                           |
| Template          | `server/templates.ts`: `playwright-test-generator`                            | Only Playwright; params are `testPath`, `command`, `stagingHost`.                                                               |
| Ingestion         | `server/ingestion/` (Playwright JSON, JUnit, generic)                         | Playwright and Karate (JUnit XML) results already parse. Mobile runners mostly emit JUnit too.                                  |

Two gaps:

1. **The catalog is empty and not versioned.** `TOWER_CATALOG_DIR` is `data/catalog/skills`, and `data/` is in `.gitignore`. Built-in skills therefore need a tracked source folder that is seeded into the catalog.
2. **Skills are chosen by hand per repository.** `applyTemplate` deliberately leaves skills alone. There is no link from "this is a Playwright repo" to "mount the Playwright skill".

## 2. Design decisions

1. **Source of truth in git:** `server/assets/skills/<id>/SKILL.md` (+ `references/`, `examples/`). Same pattern as `server/assets/control-tower/`.
2. **Seed on startup:** copy the built-in folders into `data/catalog/skills/` if missing or if the shipped hash changed. Built-ins are marked `builtIn: true` (new optional field on `SkillRef`) so the UI can tell them from user-authored catalog skills and so users cannot silently edit them in place. They can fork one under a new id.
3. **Ids:** authoring skills `playwright-testing`, `karate-api-testing`, `mobile-testing`, plus a trimmed execution skill per stack for the executer: `playwright-execution`, `karate-execution`, `mobile-execution`. All match `SKILL_ID` (`^[a-z0-9]+(-[a-z0-9]+)*$`). Six folders in total.
4. **Skills are instructions only, never authority.** A skill cannot widen edit, bash or webfetch rights. Authority stays in the agent's `Authority` and the template. Skills teach _how_ to write good tests inside the allowed envelope. This keeps the existing governance story intact: the skill hash is evidence, the permissions are the control.
5. **Runtime-neutral content.** Plain `SKILL.md` works for Claude Code, Codex and OpenCode with no per-runtime variants.
6. **Pinned and reviewable.** Skill content is hashed at deploy, so an edited built-in shows as drift until re-published, exactly like prompts.

## 3. Skill content (what each one teaches)

All three share one skeleton so agents behave predictably:

```
---
name: <id>
description: <when to use it, one sentence, trigger-rich>
---
# When to use / when not to
# Project detection (files that prove this stack is present)
# Conventions (layout, naming, selectors/endpoints, data, waits)
# Workflow by stage (implement / execute / verify notes)
# The one run command and how to read its output
# Reporting contract (what the Verifier must cite as evidence)
# Anti-patterns (flaky waits, shared state, assertion weakening)
```

### 3.1 `playwright-testing`

- Detect: `playwright.config.*`, `@playwright/test` in `package.json`.
- Conventions: role/label/test-id locators first, web-first assertions, no `waitForTimeout`, fixtures for auth and data, one behaviour per test, Page Objects only when reused.
- Execute: run only the approved command; read the JSON reporter output (matches `server/ingestion/playwright.ts`); on failure, read the trace/error context before changing anything.
- Repair rules: fix the locator or timing, never delete or weaken an assertion (this is what `reviewPolicy.assertionChanges` gates).
- Reference file: locator priority table, reporter config snippet that produces the JSON the Tower ingests.

### 3.2 `karate-api-testing`

- Detect: `karate-config.js`, `*.feature` files under a Karate runner, `karate-core` in `build.gradle` or `build.gradle.kts`. Gradle only; Maven projects are out of scope for v1.
- Conventions: one feature per resource, `Background` for base URL and auth, `match` with fuzzy markers (`#string`, `#number`, `##null`), schema reuse via `read()`, data-driven `Scenario Outline`, tags for smoke vs regression, environment through `karate.env`.
- Execute: the JUnit XML under `build/test-results/test/` is what the existing JUnit parser ingests; the skill states the exact runner flag and report path to use.
- Safety notes: no real credentials in features (pull from `karate-config.js` or env), no calls outside the allowed staging host.
- Note: `.gitignore` already lists `.karate-test-management/`, so there is prior Karate use in this repo to confirm conventions against.

### 3.3 `mobile-testing`

Scope decided: v1 is **one skill, framework-agnostic with two concrete tracks (Appium and Maestro)**:

- Appium (WebdriverIO or Java client) for native, hybrid and mobile web.
- Maestro for flow-based tests.
- Common content: selector strategy (accessibility id before xpath), device/emulator matrix, permissions and app-state reset between tests, gesture and keyboard pitfalls, network conditioning, screenshots and video on failure, and a flakiness checklist.
- Execute: runs against a simulator/emulator only; physical devices and cloud farms are out of scope for v1. Output via JUnit (Appium runners, Maestro `--format junit`).

## 4. How the skills enter the workflow

### 4.1 Which agent gets which skill

| Stage / agent           | Skill use                                                                                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| research                | Detect the stack from repo files; report which skill applies. Read-only.                                                                                                                                |
| plan (planner)          | Plan tests in the skill's conventions (what to cover, tags, data, selectors).                                                                                                                           |
| implement (implementer) | Primary consumer: writes tests under `testPath`, following the skill.                                                                                                                                   |
| execute (executer)      | Gets the trimmed `<stack>-execution` skill only: run the one approved command, read results, classify failures (product bug vs test bug vs environment), report. No authoring guidance. No edit rights. |
| verify (verifier)       | Uses the skill's "reporting contract" to decide what counts as evidence.                                                                                                                                |
| reviewer                | Gets the skill so review criteria match the conventions (flaky waits, weakened assertions). Read-only.                                                                                                  |

Default mounting: the authoring skill goes on `research`, `planner`, `implementer`, `verifier`, `reviewer`; the executer gets only the trimmed execution skill. Execution skills stay under about 2 KB: command, report location, how to read it, failure classification, reporting format. Context cost matters (`docs/context-optimization-plan.md`), so skill bodies stay short and push detail into `references/` that the agent reads on demand.

### 4.2 Picking skills per repository

1. **Detection:** extend discovery with `detectTestStacks(repoPath)` returning `playwright | karate | mobile` from marker files (section 3). Shown on the Repository/Binding page as "Detected: Playwright, Karate".
2. **Suggestion, not auto-apply:** the binding UI pre-selects the matching built-in skills on the stage agents and the owner confirms. Matches the existing principle that skills are chosen per repository by a person.
3. **Templates:** generalise `GovernanceTemplate` with `stack` and `skills`:
   - `playwright-test-generator` (existing) gains `skills: ['playwright-testing']`.
   - New `karate-api-test-generator`: `testPath` like `src/test/java/**/*.feature`, command like `./gradlew test --tests UsersRunner` (checked against `SAFE_COMMAND`: plain characters, no shell operators; the JUnit XML lands in `build/test-results/test/`), staging host for the API.
   - New `mobile-test-generator`: `testPath` like `tests/mobile/**`, command for the chosen runner.
   - `applyTemplate` still never edits prompts; it now also returns the skill ids to mount, and the UI shows them as a diff the owner approves.
4. **Orchestrator:** unchanged. It already delegates by stage; skills ride along because they are mounted on the stage agents.

### 4.3 Governance and evidence

- Deployed skill ids and hashes already land in the evidence snapshot; add `builtIn` and the shipped version to that record.
- Revoking a built-in skill reuses `revokedSkills` and `unmountSkillsAt`.
- Run Inspector: skill invocations already pass the probe as tool `skill`; add a small "skill used" marker in the timeline so reviewers can see which guidance shaped a run.
- Org policy can deny a built-in skill fleet-wide via the existing `revokedSkills` path.

## 5. Implementation steps

1. **Types:** add optional `builtIn?: boolean` and `version?: string` to `SkillRef` (and the deployment snapshot shape). Back-compatible, no migration.
2. **Assets:** create `server/assets/skills/{playwright-testing,karate-api-testing,mobile-testing}/` with `SKILL.md` and `references/`.
3. **Seeding:** `server/builtin-skills.ts` with `seedBuiltInSkills()` called at server start; idempotent, hash-compared, never overwrites a user-authored skill of the same id (log and skip instead).
4. **Discovery:** mark seeded skills `builtIn`; add `detectTestStacks`.
5. **Templates:** add `stack` and `skills` to `GovernanceTemplate`; add the two new templates; extend `validateTemplateParams` only if new params appear.
6. **API + UI:** expose detected stacks and suggested skills; show a "Built-in" badge and a suggested-skills banner in the agent editor / binding page; confirm step before mounting.
   6a. **Import and fork:** an Import action copies a discovered global or repo skill into `data/catalog/skills/` (source becomes `tower-catalog`, `builtIn` unset), after which the normal install, hash, drift and revoke paths apply. Fork of a built-in is the same copy under a new id. Import rules: validate frontmatter (`name` equals folder, `SKILL_ID` shape), refuse an id that collides with a built-in, show the owner the content and hash before it is added, and record who imported it in the audit log. Imported skills are instructions only, so they get no extra authority, but they are untrusted text that reaches agent prompts, so import requires owner approval like an instruction change.
7. **Evidence and Inspector:** record `builtIn` and version; add the skill-used marker.
8. **Docs:** a "Built-in skills" section in `README.md` and `docs/status.md`; a short authoring guide for adding a fourth skill.

## 6. Testing

- **Unit:** seeding is idempotent and does not clobber user skills; detection from fixture directories; `applyTemplate` returns the right skill ids; revoked built-in is unmounted.
- **Frontmatter lint test:** every shipped skill has `name` equal to its folder, a non-empty description, and stays under a size budget (e.g. 6 KB for authoring skills, 2 KB for execution skills) to protect context. Import tests: collision with a built-in id is refused, fork produces an editable copy, a malformed imported skill is rejected.
- **Materializer tests:** existing Claude Code and Codex materializer tests extended so a built-in skill lands in `.claude/skills/<id>` and `.codex/skills/<id>`.
- **Ingestion fixtures:** add a Karate JUnit fixture and a mobile (Maestro/Appium) JUnit fixture beside the existing ones, so the "reporting contract" in each skill is backed by a parser test.
- **Live check (manual, per runtime):** run a small generate-and-execute task against a fixture repo per stack and confirm the agent loaded the skill and stayed inside its authority. The repo already does this kind of live verification for Claude Code and Codex.
- **E2E:** extend `e2e/control-tower.spec.ts` for the suggested-skills banner and the confirm step.

## 7. Rollout order

1. Seeding + `playwright-testing` + `playwright-execution` + template wiring (smallest slice, exercises the whole path; the Playwright template and ingestion already exist).
2. `karate-api-testing` + `karate-execution` + its template + Karate fixture. (Import/fork can also land here or as its own slice; it does not depend on the Karate or mobile skills.)
3. `mobile-testing` + its template + fixture.
4. Detection, UI suggestions, Inspector marker.

Steps 2 and 3 are independent once step 1 lands and can be done in parallel.

## 8. Open decisions

1. ~~**Mobile scope**~~ Decided: one skill covering Appium and Maestro.
2. ~~**Karate runner**~~ Decided: Gradle only, via the wrapper (`./gradlew test --tests <Runner>`).
3. ~~**Executer skill**~~ Decided: the executer gets a trimmed, execution-focused skill per stack.
4. ~~**Editing built-ins**~~ Decided: read-only. To customise, fork under a new id (copy becomes a normal, editable catalog skill with `builtIn` unset).
5. ~~**Distribution**~~ Decided: importing is allowed. Discovery already lists skills from `~/.claude/skills`, `~/.agents/skills` and the OpenCode global folder; the plan adds an explicit **Import** action (section 5, step 6a).
