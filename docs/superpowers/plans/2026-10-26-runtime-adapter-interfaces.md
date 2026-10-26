# Runtime adapter interfaces (phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put every runtime-specific call behind three interfaces (`RuntimeDriver`, `RuntimeMaterializer`, `RuntimeIntrospection`) with OpenCode as adapter number one, so a second runtime can be added without touching the orchestrator, reviewer or API.

**Architecture:** New `server/runtime/` holds the interfaces, a registry, and an OpenCode adapter that **wraps** the existing code (`opencode-server.ts`, `deploy.ts`, `mcp.ts`) instead of moving it. The orchestrator, stage reviewer and `index.ts` stop importing OpenCode modules and talk to a `Runtimes` registry; a binding names its runtime (`runtime?: 'opencode'`, default `opencode`). Transcript parsing (commands, denied calls, usage, diff) moves behind `driver.collect`, so the orchestrator only sees normalised evidence.

**Tech Stack:** TypeScript (ESM, `.js` import suffixes), vitest, zod, Node `node:sqlite`. No new dependencies.

**Spec:** [docs/adapters-scoping.md](../../adapters-scoping.md), sections 2, 3 and 6 (phase 1) and 11.1.

## Global Constraints

- **No behaviour change.** All 739 existing tests pass at the end of every task, with only the test-helper edits named in Task 3.
- OpenCode files are **not moved or renamed** in this phase: `opencode-server.ts`, `opencode-cli.ts`, `deploy.ts`, `compile.ts`, `mcp.ts`, `discovery.ts`, `probe.ts`, the plugin assets.
- No compiled output changes: `COMPILER_VERSION` stays 12, `.opencode/**` paths and file contents are byte-identical.
- A binding without `runtime` means `opencode`; no data migration. The field is optional in `Binding` and in the zod schema.
- Call order and call counts against OpenCode are unchanged (stage run: `createSession`, `prompt`, `diff`, `messages`, then children; reviewer: `createSession`, `prompt`, `messages`, then children; no `diff` for a reviewer session).
- Commit per task, on branch `run-inspector-phase1`, messages without any co-author or "generated with" line.
- Interfaces carry only what the orchestrator uses today (YAGNI): no skills discovery, no effective-permissions view, no neutral tool vocabulary yet (phases 2 to 4).

## Review Focus

Failure modes the spec implies but no existing test exercises; each is pinned by a named test in the owning task.

1. A provider error returned with HTTP 200 must still surface as a thrown error from `driver.prompt`, never as an empty successful turn (Task 2).
2. A reviewer session must not trigger a `diff` call (extra HTTP, and `diff` fails on sessions with no edits) (Task 2).
3. An older binding with no `runtime` field resolves to OpenCode; an unknown runtime id fails with a clear message instead of `undefined is not a function` (Task 1).
4. `stop` while a stage is in flight still aborts the right session in the right repository (Task 3).
5. After a publish or revoke the repository's runtime process is released so the next run reads the new config; shutdown stops them all (Task 4).

---

### Task 1: Interfaces, registry and `Binding.runtime`

**Files:**

- Create: `server/runtime/types.ts`, `server/runtime/registry.ts`, `server/runtime/registry.test.ts`
- Modify: `src/types.ts` (add `runtime?: RuntimeId` to `Binding`, export `RuntimeId`, `RUNTIME_IDS`), `server/schemas.ts` (accept optional `runtime` on the binding patch schema if one exists; otherwise only the type)

**Interfaces:**

- Produces, in `server/runtime/types.ts` (`RuntimeId` is defined in `src/types.ts` so the UI can use it):
  ```ts
  export interface RuntimeSession {
    id: string
  }
  export interface PromptRequest {
    agent: string
    text: string
    model?: string | null
  }
  export interface TurnResult {
    text: string
  }
  export interface ChangedFile {
    file: string
    status?: string
    patch: string
  }
  export interface DeniedCall {
    tool: string
    target: string
    detail: string
  }
  export interface SessionEvidence {
    changedFiles: ChangedFile[]
    commands: CommandRecord[]
    deniedCalls: DeniedCall[]
    usage: Usage
  }
  export interface RuntimeDriver {
    createSession(repositoryPath: string, title: string): Promise<RuntimeSession>
    prompt(repositoryPath: string, sessionId: string, request: PromptRequest): Promise<TurnResult>
    collect(repositoryPath: string, sessionId: string): Promise<SessionEvidence>
    usage(repositoryPath: string, sessionId: string): Promise<Usage>
    abort(repositoryPath: string, sessionId: string): Promise<boolean>
    release(repositoryPath: string): Promise<void>
    stopAll(): Promise<void>
  }
  export interface DeployRequest {
    binding: Binding
    skills: SkillRef[]
    towerUrl: string
    pluginSecret: string
    orgDeny: { reason: string; at: string } | null
  }
  export interface RuntimeMaterializer {
    deploy(request: DeployRequest): Promise<DeploymentResult>
    readPolicy(repositoryPath: string): Promise<PluginPolicy | null>
    renewPolicy(
      binding: Binding,
      secret: string,
      orgDeny: { reason: string; at: string } | null,
      now?: Date,
      force?: boolean,
    ): Promise<RenewResult>
    revoke(binding: Binding, towerUrl: string, secret: string): Promise<void>
  }
  export interface RuntimeModel {
    id: string
    provider: string
    name: string
  }
  export interface RuntimeIntrospection {
    models(repositoryPath: string): Promise<RuntimeModel[]>
    mcpServers(repositoryPath: string): Promise<McpServerInfo[]>
  }
  export interface RuntimeAdapter {
    id: RuntimeId
    driver: RuntimeDriver
    materializer: RuntimeMaterializer
    introspection: RuntimeIntrospection
  }
  ```
- Produces, in `server/runtime/registry.ts`:
  ```ts
  export interface Runtimes {
    forId(id: RuntimeId): RuntimeAdapter
    forBinding(binding: Pick<Binding, 'runtime'>): RuntimeAdapter
    stopAll(): Promise<void>
  }
  export function createRuntimes(adapters: RuntimeAdapter[]): Runtimes
  export function staticRuntimes(driver: RuntimeDriver): Runtimes   // tests: materializer and introspection throw if used
  export const runtimeOf = (binding: Pick<Binding, 'runtime'>): RuntimeId   // binding.runtime ?? DEFAULT_RUNTIME
  ```
- `RUNTIME_IDS = ['opencode'] as const` and `DEFAULT_RUNTIME: RuntimeId = 'opencode'` live in `src/types.ts`.

- [ ] **Step 1: Write the failing test** `server/runtime/registry.test.ts`
  - `runtimeOf({})` is `'opencode'`; `runtimeOf({ runtime: 'opencode' })` is `'opencode'`.
  - `createRuntimes([adapter]).forBinding({})` returns the adapter; `.forId('nope' as RuntimeId)` throws `/Unsupported runtime "nope"/`.
  - `staticRuntimes(driver).forBinding({}).driver` is `driver`; `.materializer.deploy(...)` rejects with `/not available/`.
  - `stopAll()` calls `stopAll` on every adapter's driver once.
- [ ] **Step 2: Run** `npx vitest run server/runtime/registry.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** the types and registry above; add `runtime?: RuntimeId` to `Binding` with a doc comment ("absent on bindings from before runtimes existed; means opencode").
- [ ] **Step 4: Run** the new test, then `npx tsc -b` — Expected: PASS, no type errors.
- [ ] **Step 5: Commit** `git commit -m "Add runtime adapter interfaces and registry"`.

### Task 2: `OpenCodeDriver` wrapping `InstancePool`

**Files:**

- Create: `server/runtime/opencode.ts` (this task adds only `OpenCodeDriver`), `server/runtime/opencode-driver.test.ts`
- No other file changes.

**Interfaces:**

- Consumes: `RuntimeDriver` and friends (Task 1); from `opencode-server.ts`: `InstancePool`, `textOf`, `commandsRun`, `failedToolCalls`, `usageOf`, `sessionUsage`.
- Produces: `export class OpenCodeDriver implements RuntimeDriver { constructor(pool: Pick<InstancePool, 'get' | 'release' | 'stopAll'>) }`. `pool.get(repo)` is called per operation (it caches per repository).

- [ ] **Step 1: Write the failing tests** (fake instance shaped like the fakes in `orchestrator.run.test.ts`: `createSession`, `prompt`, `abort`, `diff`, `messages`, optional `children`):
  - `createSession('/r', 'T')` returns `{ id }` from the instance and passes the title.
  - `prompt` passes `agent`, text and model through and returns `{ text }` equal to `textOf(message)`.
  - **Review Focus 1** `prompt rejects when the message carries info.error` — the instance returns `{ info: { role: 'assistant', error: { name: 'ProviderError', data: { message: 'quota' } } }, parts: [] }`; the fake keeps the real `OpenCodeInstance.prompt` contract by throwing as the real one does, so test the real class with a stubbed `fetch` as well: `await expect(driver.prompt(...)).rejects.toThrow(/ProviderError: quota/)`.
  - `collect` returns `changedFiles` mapped from `file ?? path` and `patch ?? diff`, `commands` equal to `commandsRun(messages)`, `deniedCalls` equal to `failedToolCalls(messages)`, `usage` equal to `await sessionUsage(instance, id, messages)`; calls happen in the order `diff`, `messages`, then children, and a throwing `diff` or `messages` yields empty arrays rather than throwing.
  - **Review Focus 2** `usage` calls `messages` (and children) but **never** `diff`; assert `diff` mock was not called.
  - `abort` resolves the instance's boolean; `release(repo)` calls `pool.release(repo)`; `stopAll()` calls `pool.stopAll()`.
- [ ] **Step 2: Run** `npx vitest run server/runtime/opencode-driver.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `OpenCodeDriver`. `collect` mirrors the order in `orchestrator.ts` `runStage` (diff with `.catch(() => [])`, then `messages` with `.catch(() => [])`, then `sessionUsage(instance, id, messages)`); no new logic.
- [ ] **Step 4: Run** the new test file and `npx tsc -b` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Add OpenCode runtime driver over the instance pool"`.

### Task 3: Orchestrator and reviewer use the driver

**Files:**

- Modify: `server/orchestrator.ts` (constructor param `pool: InstancePool` → `runtimes: Runtimes`; `runStage` ~lines 670–760; `stop`/abort ~line 1194; remove imports of `opencode-server`), `server/stage-review.ts` (`ReviewHost.pool` → `runtimes: Runtimes`; session creation, prompts and usage ~lines 165–205), `server/index.ts` (construct the registry and pass it: `new Orchestrator(store, runtimes, inspector)`)
- Modify tests, helper bodies only: `server/orchestrator.run.test.ts`, `server/orchestrator.control.test.ts`, `server/orchestrator.durable.test.ts`, `server/inspector-journey.test.ts`
- Test: those suites, unchanged assertions

**Interfaces:**

- Consumes: `Runtimes.forBinding(binding).driver` and the `RuntimeDriver` methods (Task 1), `OpenCodeDriver` (Task 2), `staticRuntimes`.
- Produces: `new Orchestrator(store: StateStore<TowerState>, runtimes: Runtimes, inspector?: …)`; `ReviewHost.runtimes: Runtimes`.

- [ ] **Step 1: Adapt the four test helpers first (they must fail to compile against the old code).** In each helper that builds the fake pool (`fakePool` in `orchestrator.run.test.ts`, `makePool` in `orchestrator.control.test.ts`, the pool builders in `orchestrator.durable.test.ts` and `inspector-journey.test.ts`) keep the fake `instance` as is and return `pool: staticRuntimes(new OpenCodeDriver({ get: async () => instance, release: async () => undefined, stopAll: async () => undefined }))` instead of the `as unknown as InstancePool` cast. Test call sites (`new Orchestrator(store, pool)`) do not change.
- [ ] **Step 2: Run** `npx vitest run server/orchestrator.run.test.ts` — Expected: FAIL (type error / `Orchestrator` still expects an `InstancePool`).
- [ ] **Step 3: Rewire `Orchestrator.runStage`:** `const driver = this.runtimes.forBinding(binding).driver`; replace `pool.get` + `createSession` by `driver.createSession(binding.repositoryPath, title)`; the abort timer by `driver.abort(binding.repositoryPath, session.id)`; `instance.prompt(...)` + `textOf` by `driver.prompt(binding.repositoryPath, session.id, { agent, text: context.prompt, model })` using `.text`; the block `diff` + `messages` + `failedToolCalls` + `commandsRun` + `sessionUsage` by one `driver.collect(...)`, then `toRepoPath` over `changedFiles` and the existing denial-merging code over `deniedCalls`. Replace the `instance.abort(stage.sessionId)` in the stop path with `driver.abort(run.repositoryPath, stage.sessionId)` using the run's own binding (`bindingOf(run)`); fall back to the OpenCode adapter when the binding is gone.
- [ ] **Step 4: Rewire `StageReviewer`** the same way, using `driver.usage(...)` for reviewer usage (no `collect`).
- [ ] **Step 5: Wire `index.ts`:** build `const runtimes = createRuntimes([...])` — the adapter list is completed in Task 4; here use `createRuntimes([{ id: 'opencode', driver: new OpenCodeDriver(pool), materializer: <deploy wrapper stub throwing>, introspection: <stub> }])` only if needed to compile, replaced in Task 4 (or reorder: do Task 4 Step 3 first if the stub is awkward).
- [ ] **Step 6: Run** `npx tsc -b && npx vitest run` — Expected: all 739 pass, including **Review Focus 4**: the existing `orchestrator.control.test.ts` stop tests (abort acknowledged / unconfirmed) pass unmodified.
- [ ] **Step 7: Verify the seam:** `grep -n "opencode-server\|opencode-cli" server/orchestrator.ts server/stage-review.ts` returns nothing.
- [ ] **Step 8: Commit** `git commit -m "Run stages and reviews through the runtime driver"`.

### Task 4: `OpenCodeMaterializer`, `OpenCodeIntrospection`, `index.ts` wiring

**Files:**

- Modify: `server/runtime/opencode.ts` (add the two classes and a factory), `server/index.ts` (publish, renew, read, revoke, models, mcp, release, shutdown)
- Test: `server/runtime/opencode-adapter.test.ts`

**Interfaces:**

- Consumes: `deployBinding`, `readPolicyFile`, `renewPolicy`, `revokeInRepo` (`deploy.ts`), `discoverMcpServers` (`mcp.ts`), `OpenCodeInstance.providers()` via the pool.
- Produces:

  ```ts
  export class OpenCodeMaterializer implements RuntimeMaterializer {} // delegates 1:1 to deploy.ts
  export class OpenCodeIntrospection implements RuntimeIntrospection {
    constructor(pool: Pick<InstancePool, 'get'>)
  }
  export function createOpenCodeAdapter(pool: InstancePool): RuntimeAdapter
  ```

  `models()` returns exactly what the `/api/models` handler builds today: `{ id: \`${provider.id}/${modelId}\`, provider: provider.id, name: model.name ?? modelId }`.

- [ ] **Step 1: Write the failing tests:**
  - `createOpenCodeAdapter(fakePool).id` is `'opencode'`; `introspection.models('/r')` maps a stub `providers()` result to the three-field shape above.
  - `materializer.readPolicy` returns `null` for a directory with no policy file and the parsed policy when `.opencode/control-tower.policy.json` exists (temp dir).
  - `materializer.renewPolicy` on a missing file returns `'missing'` (delegation proof, same as `deploy.ts` today).
  - **Review Focus 5** `driver.release('/r')` calls `pool.release('/r')` and `driver.stopAll()` calls `pool.stopAll()` (already in Task 2; assert again through the adapter object).
- [ ] **Step 2: Run** `npx vitest run server/runtime/opencode-adapter.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the classes and `createOpenCodeAdapter`, delegating without logic.
- [ ] **Step 4: Rewire `server/index.ts`:** `runtimes = createRuntimes([createOpenCodeAdapter(pool)])`; publish uses `runtimes.forBinding(binding).materializer.deploy({ binding: narrowForDeploy(next, org), skills, towerUrl: TOWER_URL, pluginSecret, orgDeny })`; renewal, `readPolicyFile` (line ~906) and `revokeInRepo` (line ~1004) go through `materializer`; `pool.release` at the two sites becomes `runtimes.forBinding(binding).driver.release(binding.repositoryPath)`; `/api/models` uses `forId(DEFAULT_RUNTIME).introspection.models`; `/api/mcp` uses `introspection.mcpServers`; shutdown uses `runtimes.stopAll()`. `registry.reapStale()` stays (process registry belongs to the OpenCode pool).
- [ ] **Step 5: Run** `npx tsc -b && npx vitest run` — Expected: all pass.
- [ ] **Step 6: Commit** `git commit -m "Route deploy, models and MCP discovery through the OpenCode adapter"`.

### Task 5: Contract suite and a runtime-free orchestrator test

**Files:**

- Create: `server/testing/fake-runtime.ts`, `server/runtime/contract.ts`, `server/runtime/contract.test.ts`, `server/orchestrator.runtime.test.ts`

**Interfaces:**

- Produces: `class FakeRuntimeDriver implements RuntimeDriver` (scripted replies and evidence, records calls); `export function runDriverContract(name: string, make: () => { driver: RuntimeDriver; script: ContractScript })` — the suite every future adapter must pass.

- [ ] **Step 1: Write the failing tests:**
  - `contract.test.ts` runs `runDriverContract` against `FakeRuntimeDriver` and against `OpenCodeDriver` over a fake instance. Contract assertions: a session id is returned; `prompt` returns the scripted text; `prompt` **rejects** when the script says the provider errored; `collect` after a prompt returns `commands` with exit codes (including a non-zero one), a `deniedCalls` entry, `changedFiles`, and `usage` where unreported usage has `reportedMessages: 0`; `abort` returns a boolean; calls for different repositories do not share sessions.
  - `orchestrator.runtime.test.ts`: a full Research → Plan run, with review rounds and a token budget, using only `FakeRuntimeDriver` (no OpenCode types imported); asserts status `passed`, the stage records, the usage ledger, and that `grep` of the file shows no `opencode` import.
- [ ] **Step 2: Run** both files — Expected: FAIL.
- [ ] **Step 3: Implement** `FakeRuntimeDriver` and `runDriverContract`.
- [ ] **Step 4: Run** `npx vitest run` — Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Add the driver contract suite and a runtime-free orchestrator test"`.

### Task 6: Seam guard, docs, verification

**Files:**

- Create: `server/runtime/seam.test.ts`
- Modify: `docs/adapters-scoping.md` (status line and a "Phase 1 done" note), `README.md` (architecture paragraph: runtime adapters), `docs/status.md` (one line)

- [ ] **Step 1: Write the failing test** `seam.test.ts`: reads the source of `server/orchestrator.ts`, `server/stage-review.ts`, `server/metrics.ts`, `server/ledger.ts`, `server/usage.ts`, `server/evidence.ts` and asserts none matches `/opencode-(server|cli)/` or `/from '\.\/deploy\.js'/`; and that `server/index.ts` imports `opencode-server` only for `InstancePool` construction.
- [ ] **Step 2: Run** it — Expected: PASS if Tasks 3 and 4 are complete, otherwise it names the leaking file.
- [ ] **Step 3: Docs** as above; keep each to a few lines.
- [ ] **Step 4: Verify** `npx tsc -b && npx vitest run && npx vite build && npx prettier --check server src docs README.md` — Expected: typecheck clean, 739 + new tests pass, build succeeds, formatting clean (ignore the untracked `docs/index.html`).
- [ ] **Step 5: Commit** `git commit -m "Guard the runtime seam; document the adapter interfaces"`.

---

## Self-review notes

- Spec coverage: section 3's driver, materializer and introspection interfaces are Tasks 1, 2 and 4; "OpenCode becomes adapter number one" and `binding.runtime` are Tasks 1 and 4; "fake runtime in tests uses the interface" is Task 5; "no behaviour change" is enforced by Global Constraints and the green suite at each task. Not in phase 1 by design: compile split, neutral tool vocabulary, enforcer shim, UI wording (phases 2 to 5).
- Type consistency: `Runtimes.forBinding(...).driver` is the only access path used in Tasks 3 to 5; `ChangedFile.file` keeps the raw runtime path and the orchestrator still applies `toRepoPath`.
- Largest risk: Task 3 touches the most code and four test helpers. It is isolated so it can be reviewed on its own; Task 4 Step 5 and Task 3 Step 5 share the `index.ts` wiring, so if the interim stub is awkward, do Task 4's adapter classes before Task 3 Step 5.
