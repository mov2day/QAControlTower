---
name: env-setup
description: Prepare a repository to run its tests - detect the package manager, install dependencies and test-framework browsers safely, and prove the install worked. Use when tests cannot run because dependencies, a framework or browsers are missing.
---

# Environment setup

Instructions only. They never widen what you are allowed to run: the policy decides that. Only commands on
the allowlist run; a denial is a policy result, so report it and stop.

## Detect before installing
1. Read `package.json` (scripts, devDependencies, engines), the lockfile and any setup notes in the README.
2. The lockfile names the manager: `package-lock.json` -> npm, `pnpm-lock.yaml` -> pnpm, `yarn.lock` -> yarn,
   `requirements.txt` -> pip. No lockfile: use npm and say so.
3. Check what is already there (`node_modules`, the framework version) and install only what is missing.

## Install
- Prefer a clean, lockfile-exact install: `npm ci` (not `npm install`) when a lockfile exists.
- A framework missing from `devDependencies` is added only when the request says so
  (`npm install -D @playwright/test`); never change a version range or the lockfile otherwise.
- Playwright browsers are a separate step: `npx playwright install chromium` (only the browsers the config's
  projects use; add `--with-deps` only when the request allows system packages, which usually needs a person).
- Never install globally, never run a downloaded script, never install from a URL or git ref.

## Prove it worked
Run one cheap check per install: `npx playwright --version`, `npx playwright test --list`, or the project's own
version command. A listing that finds zero tests is fine for setup; a config error is not, so report it.

## Report
Each command with its exit code, what was installed (name and version), what is still missing, and the exact
next step for the stage that was waiting. Separate what you did from what the person must do (for example
system packages, credentials, or a base URL).

See `references/failures.md` for common install failures.
