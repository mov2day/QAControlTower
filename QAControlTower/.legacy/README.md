# QA Control Tower demo

Local, deterministic Control Tower demonstration for governed AI test automation. It deliberately models the control plane and an isolated repository data plane; it does **not** claim that a prompt or OpenCode permission matcher is an OS sandbox.

## Run

```powershell
pnpm install
pnpm dev
```

Open `http://localhost:5173`. The API runs on port `8787`; its persisted state is written to the ignored `data/control-tower.json` file. Use the **Platform admin** role to reset the rehearsal state.

## Demonstrated controls

- Versioned, expiring Ed25519-signed policy bundle, verified before a fixture run.
- Repository-owner, platform-admin, QA-reviewer, and viewer permissions enforced by the API.
- Explicit path, skill, shell, delegation, network, budget, review, and fail-closed policy representation.
- Real per-run local workspace creation and generated `tests/generated/cart-remove-item.spec.ts` fixture with diff, transcript, trace locator, logs, and review verdict.
- Recorded denials for source writes, unselected skill loads, and `git push`.
- Destructive profile and skill revocation that require confirmation/reason, publish a new bundle, deny future runs, and stop active isolated runs.
- Persistent audit history with event time, actor, role, policy version, run ID, rule ID, and correlation ID.

## Verify

```powershell
node_modules\.bin\tsc.cmd -b
node_modules\.bin\vite.cmd build
node_modules\.bin\vitest.cmd run
node_modules\.bin\playwright.cmd test
```

The Playwright suite starts clean local API and Vite processes. Browser verification requires Playwright Chromium (`node_modules\.bin\playwright.cmd install chromium`).

## Deliberate boundary

This is the runbook's chosen deterministic local-adapter mode. There is no live OpenCode process, external staging target, production credential, or real network tool access. Therefore its evidence proves the demo's implemented control-plane behavior, not live OpenCode compatibility or OS/container isolation in a production deployment.
