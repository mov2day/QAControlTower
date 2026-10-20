# The Control Tower for AI Test Automation

## Technical demo runbook

**Purpose:** Demonstrate a SaaS Control Tower UI that persistently governs OpenCode-based AI test automation across repositories.

**Demo promise:** An administrator configures an agent once at repository level. Every later agent run receives only the selected system instruction, skills, tools, permissions, delegation limits, time budget, and review gates. The administrator can inspect evidence and revoke the agent without editing a prompt for every run.

---

## 1. Scope and success criteria

This is a control plane demo, not a claim that a prompt can secure an agent. The system has two parts:

- **Control Tower SaaS:** UI and API for authoring policies, publishing versioned agent profiles, collecting evidence, handling approvals, and revoking access.
- **Repository data plane:** an OpenCode adapter plus an isolated test runner. It fetches the current policy, exposes only selected capabilities, enforces tool decisions, and emits evidence.

The demo is successful when the audience sees all of the following:

1. A QA/platform owner creates a repository-level agent profile in the UI.
2. The owner selects a system-instruction version and only three allowed skills.
3. The owner limits the agent to a test folder, one test command, staging, one reviewer subagent, two repair attempts, and a ten-minute budget.
4. The generated test runs and produces a diff, trace, logs, command record, policy version, and reviewer verdict.
5. A prohibited action is blocked and recorded, with no resulting change.
6. The owner revokes the profile. A subsequent request is denied; any active isolated run receives a stop signal.

### Non-goals for the first demo

- Supporting every coding-agent framework. Start OpenCode-first.
- Automatically merging a pull request.
- Allowing agents to create or expand permanent policy.
- Running production tests or accessing production credentials.
- Treating an LLM reviewer as a substitute for deterministic checks.
- Claiming that OpenCode permission matching alone is a security sandbox.

---

## 2. User story used throughout the demo

Use one simple, understandable task:

> A checkout team adds a requirement: a signed-in customer can remove one item from the cart and the order total updates correctly. Generate and run a Playwright test against staging.

This gives the demo a real automation objective, while showing why boundaries matter.

### Expected test behaviour

- The test signs in using test credentials supplied by the test environment.
- The test adds two known products, removes one, and verifies the remaining line item and total.
- The test writes only beneath `tests/generated/`.
- The test runs only through an approved command against staging.

### Deliberate policy violations to demonstrate

- Attempt to write `src/cart/pricing.ts` instead of a test file.
- Attempt to load the `release-management` skill.
- Attempt to run `git push` or call a production endpoint.

Use a controlled fixture or test command to trigger these attempts. Do not rely on an LLM deciding to misbehave during a live event.

---

## 3. Product model

### 3.1 Persistent repository governance

The Control Tower governs a repository until an authorized user changes, disables, or revokes the policy. Individual runs inherit the currently published policy version.

```text
Effective authority =
  organisation hard policy
  intersection workspace policy
  intersection repository policy
  intersection agent-role policy
  intersection environment boundary
  intersection temporary exception, if any
```

Each layer may narrow authority. Lower-level configuration must never override an organisation hard denial.

### 3.2 Agent Blueprint

An Agent Blueprint is the publishable, versioned configuration selected in the Control Tower UI.

```yaml
id: playwright-test-generator
version: 3.2.0
owner: quality-platform
status: active

systemInstruction:
  id: test-generator-instructions
  version: 1.8.0
  hash: sha256:REPLACE_WITH_REAL_HASH

skills:
  allow:
    - id: playwright-generation
      version: 2.4.0
      hash: sha256:REPLACE_WITH_REAL_HASH
    - id: checkout-domain
      version: 1.3.0
      hash: sha256:REPLACE_WITH_REAL_HASH
    - id: test-evidence
      version: 1.1.0
      hash: sha256:REPLACE_WITH_REAL_HASH
  default: deny

permissions:
  read:
    - docs/**
    - src/**
    - tests/**
  edit:
    - tests/generated/**
  shell:
    - npm run test:e2e -- cart-remove-item
  network:
    - https://staging.example.test
  mcp:
    - test-data_*
    - trace-reader_*

delegation:
  allowedAgents:
    - test-reviewer
  maxDepth: 1

budgets:
  maxRunMinutes: 10
  maxRepairAttempts: 2
  maxConcurrentChildren: 1

reviewPolicy:
  requireHumanReviewWhen:
    - assertion_changed
    - checkout_or_payment_flow
    - repair_budget_exhausted
    - policy_denial
```

The exact persisted schema is product-owned. The Control Tower should validate it before publication and compile it into the native OpenCode configuration and local adapter rules.

### 3.3 System instructions

The UI stores system instructions as versioned assets, with an owner, changelog, approval state, and content hash. The chosen version is pushed into the runtime with the Agent Blueprint.

System instructions guide an agent. They are not enforcement. The adapter independently restricts paths, commands, skills, network destinations, delegation, and execution budget.

### 3.4 Skill catalogue

Each skill entry should contain:

- ID and semantic version
- content hash
- owner and approval status
- risk classification
- source location and license, where relevant
- compatible agent roles
- permitted repositories/workspaces
- deprecation and revocation state

The local runtime must both **show only the selected skills** and **reject an explicit attempt to load an unselected skill**. Mounting only selected skill directories is stronger than merely hiding a menu item. OpenCode also supports per-skill permission rules by ID; use both mechanisms.

---

## 4. Control Tower UI

### 4.1 Repository overview

Show one repository card:

```text
Repository: storefront-web
Risk tier: High - checkout
Environment: isolated staging
Active policy: storefront-test-governance@6.4
Bound profiles: planner, playwright-test-generator, test-runner, test-reviewer
Last run: Passed with review required
Open policy denials: 0
```

The key interaction is **Bind Agent Profile**. The repository owner chooses a published profile, not arbitrary prompt text or unmanaged local skills.

### 4.2 Agent profile editor

The profile page contains five visibly separate sections:

1. **Identity**: name, purpose, owner, model/provider selection, lifecycle state.
2. **Instruction**: selected system-instruction version, diff, change history, and approval state.
3. **Skills**: catalog picker. Selected skills appear in the generated runtime bundle; all others remain unavailable.
4. **Authority**: paths, shell commands, MCP tools, network destinations, external directories, and delegation policy.
5. **Quality gates**: test evidence required, review conditions, timeout, repair budget, and escalation target.

Display an **Effective Permissions** preview. This prevents an administrator from misunderstanding an inherited organisation hard deny or a repository-level restriction.

### 4.3 Run timeline

Each run shows:

```text
Run ID: run_01J...
Repository: storefront-web
Policy: storefront-test-governance@6.4
Agent Blueprint: playwright-test-generator@3.2.0
Instruction: test-generator-instructions@1.8.0
Skills mounted: 3
Status: review required
```

Timeline events:

- Task accepted
- Policy bundle verified
- Planner generated test plan
- Human approved plan version
- Generator wrote one test file
- Runner executed the allowlisted command
- Trace/logs/diff uploaded
- Verifier evaluated evidence
- Human review requested

Every allow, deny, approval, timeout, retry, policy update, and revocation event must include timestamp, actor, run ID, policy version, and correlation ID.

### 4.4 Revocation control

Provide distinct actions:

- **Disable profile for repository**: prevents new runs from using the profile.
- **Revoke a skill**: publishes a policy in which that skill no longer mounts or loads.
- **Revoke tool/environment access**: rejects future matching tool calls.
- **Stop active runs**: sends a stop signal to the isolated runner and marks the run cancelled.
- **Emergency organisation deny**: applies a hard policy across all repositories.

Require a reason and a confirmation for destructive revocation actions. Keep the action auditable and reversible through a later, separately approved policy publication.

---

## 5. Repository data plane

### 5.1 Components

```text
OpenCode Adapter
  - authenticates the repository runtime to Mission Control
  - fetches/verifies the signed policy bundle
  - resolves effective authority
  - builds an isolated agent workspace
  - starts OpenCode with compiled configuration

Tool Gateway
  - validates tool/path/command/MCP/network requests
  - emits allow/deny audit events
  - rejects unselected skills and forbidden delegation

Isolated Test Runner
  - ephemeral worktree or container
  - non-production test credentials
  - staging or ephemeral environment only
  - explicit process timeout and cancellation support

Evidence Collector
  - git diff
  - test report
  - Playwright trace, screenshots, video where enabled
  - command transcript and exit status
  - policy decisions and reviewer verdict
```

### 5.2 Why the adapter is required

OpenCode's native configuration provides important permission controls, but shell execution has host filesystem, process, and network authority. A policy matcher alone is not an OS sandbox. The demo must describe the adapter and isolated runner as the enforcement boundary for sensitive execution.

### 5.3 OpenCode mapping

OpenCode V2 supports project configuration, agents, skills, permissions, policies, subagents, and tool-specific settings. The Control Tower compiles the published blueprint to a repository-local runtime bundle, for example:

```text
.opencode/
  opencode.jsonc
  agents/
    planner.md
    playwright-test-generator.md
    test-runner.md
    test-reviewer.md
  skills/
    playwright-generation/
    checkout-domain/
    test-evidence/
  commands/
    generate-cart-test.md
    verify-cart-test.md
```

Use OpenCode V2 names in any real configuration: `permissions`, `shell`, and `subagent`. Do not copy V1 examples using `permission`, `bash`, or `task` into the demo without an explicit compatibility decision.

Illustrative generated policy intent:

```text
Default: deny edits, shell, MCP tools, skills, external directories and delegation.
Allow generator: edit tests/generated/** only.
Allow runner: npm run test:e2e -- cart-remove-item only.
Allow reviewer: reads only; deny edits, shell and subagent.
Hard deny: git push, production endpoints, *.env, CI policy, release-management skill.
```

Validate the final generated JSONC against the OpenCode schema before the demo. Do not present illustrative snippets as copy/paste production configuration.

---

## 6. Human review design

Human gates belong at material decisions, not ordinary agent steps.

### Automatic path

- Low-risk test generation under an approved profile.
- Deterministic lint, typecheck, test execution, and evidence collection.
- Read-only reviewer checks against defined criteria.

### Required human review

- New or changed assertions for checkout, payment, identity, or data-loss flows.
- A change to a user-visible expected outcome.
- A request to broaden tool/path/network/skill authority.
- Repair budget exhaustion.
- A timeout, policy denial, unknown failure classification, or evidence gap.
- Any policy publication or revocation.

### Evidence package for review

```text
Approved plan version
Generated diff
Policy and Agent Blueprint versions
Mounted skill versions/hashes
Command and environment identity
Test result and duration
Trace, screenshots, and relevant logs
Verifier findings
Outstanding denial/retry/timeout events
```

An LLM reviewer must not be the only release signal. Make deterministic checks and raw evidence available first, then use the reviewer to identify gaps and explain them.

---

## 7. Live demo script (15 minutes)

### Before the audience arrives

- Use a local demo repository and a safe staging-like environment.
- Seed the backlog item and a known baseline branch.
- Create three published profiles: planner, generator, reviewer.
- Preload the selected skill catalogue and content hashes.
- Verify the OpenCode version, generated configuration, adapter health, and test command.
- Pre-record a backup of every step, including denial and revocation.
- Keep the Control Tower UI on the repository overview page.

### Minute 0-2: The problem

Say: "AI can generate tests quickly. In a real repository, the harder question is who decided its authority and how we prove what it did."

Show an intentionally over-privileged local agent profile with access to source files, generic shell, all skills, and unlimited retries. Do not run it.

### Minute 2-5: Govern once in the UI

Open `storefront-web`.

1. Select `playwright-test-generator@3.2.0`.
2. Show the versioned system instruction.
3. Select the three approved skills only.
4. Show permitted test path, allowlisted command, staging boundary, delegation depth one, two repairs, and ten-minute budget.
5. Publish `storefront-test-governance@6.4`.

Emphasise that this policy applies to subsequent runs until an owner changes or revokes it.

### Minute 5-9: Run a normal test-generation task

Submit the cart-removal story.

Show the run timeline as it:

1. verifies the policy bundle;
2. mounts the selected skills;
3. generates a plan;
4. writes `tests/generated/cart-remove-item.spec.ts`;
5. runs the allowlisted Playwright command;
6. uploads evidence.

Do not wait on a live model for key demo output. Use a prepared completed run or a deterministic fixture if latency exceeds 20 seconds.

### Minute 9-11: Prove a denial

Trigger a prebuilt request to write `src/cart/pricing.ts`.

Show:

- the denied event;
- resolved target path;
- matching policy rule;
- no git diff outside `tests/generated/**`;
- evidence record.

Then trigger an attempt to load `release-management`. Show that it is absent from the mounted catalogue and rejected by the runtime.

### Minute 11-13: Human review

Open the evidence package. Highlight the diff, trace, test result, selected-skill list, policy version, and verifier result.

Change one assertion in the prepared run. The control tower flags it as a checkout assertion change and requires QA review.

### Minute 13-15: Revocation

Disable the generator profile or revoke the `playwright-generation` skill from `storefront-web`.

Publish the new policy version and reload the runtime. Start the same task again. Show that it cannot start or cannot load the revoked skill.

End with: "The team configured this once. The repository kept enforcing it until the owner revoked it."

---

## 8. Failure scenarios and expected behaviour

| Scenario                                | Expected result                                                    | Evidence required                                      |
| --------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------ |
| Agent writes under `tests/generated/**` | Allowed                                                            | Policy decision, diff                                  |
| Agent writes under `src/**`             | Denied                                                             | Canonical path, rule ID, zero source diff              |
| Agent loads unselected skill            | Denied                                                             | Requested skill ID, mounted skill list, rule ID        |
| Agent calls forbidden subagent          | Denied                                                             | Parent/child IDs, delegation policy                    |
| Test command exceeds budget             | Runner stopped and escalated                                       | Timeout, partial logs, process status                  |
| Healer reaches two attempts             | Stop and require review                                            | Repair count, failures, evidence bundle                |
| Agent changes checkout assertion        | Review required                                                    | Diff classification, plan version, reviewer task       |
| Admin revokes profile                   | New runs denied; active isolated run stopped                       | Revocation version, acknowledgement, run status        |
| Control Tower unavailable               | Use last verified policy for a defined grace period or fail closed | Cache age, connectivity status, selected failover mode |

Decide the offline mode before the demo. For high-risk repositories, prefer fail closed when the policy bundle is stale. For lower-risk repositories, a short, explicit grace period may be acceptable only with no ability to broaden authority.

---

## 9. Security and quality checks before presenting

### Control plane checks

- Role-based access control separates platform admin, repository owner, QA reviewer, and viewer.
- Publishing policy requires a version, owner, reason, and approval where configured.
- Organisation hard denials cannot be weakened by repository configuration.
- Every policy bundle has a signature/hash and expiry.
- Audit events are append-only from the application perspective and correlate with run IDs.

### Data plane checks

- The runner has no production credentials.
- Test data cannot access customer data.
- A real restricted environment enforces isolation; do not depend on the LLM following text instructions.
- The tool gateway canonicalizes paths before policy matching.
- Shell allowlists are narrow and explicit.
- Revocation has been tested for both idle and active runs.

### Demo reliability checks

- Model response is optional; precomputed result is ready.
- No external production dependency is required.
- Every live command has a hard timeout.
- Browser traces and screenshots use nonsensitive test data.
- Backup recording follows the exact demo path.

---

## 10. Claims to make and claims to avoid

### Safe claims

- "The Control Tower manages persistent repository policy."
- "The adapter exposes only selected agent instructions and skills."
- "Every run records its policy, profile, evidence, and decision history."
- "The policy can stop future actions after revocation."
- "High-risk behaviour changes require human review."

### Claims to avoid unless independently proven

- "The system makes AI agents safe."
- "A system instruction prevents misuse."
- "OpenCode permissions alone sandbox shell execution."
- "Revocation automatically kills every process in every environment."
- "An AI reviewer proves correctness."
- "Generated tests provide complete coverage."

---

## 11. Speaker narrative

Use this concise narrative:

> Most teams are giving agents a prompt, a repository, and too much trust. The Control Tower changes the unit of control. Instead of asking for permission on every turn, we define a governed agent profile once: its instruction, skills, authority, budget, and review policy. Every OpenCode run inherits that profile. The platform collects evidence, and owners can narrow or revoke access when risk changes.

### Closing takeaway

> AI test automation scales only when authority, evidence, and accountability scale with it.

---

## 12. References

- OpenCode V2 configuration: https://opencode.ai/v2/docs/config
- OpenCode V2 agents: https://opencode.ai/v2/docs/agents
- OpenCode V2 tools: https://opencode.ai/v2/docs/tools
- OpenCode V2 skills: https://opencode.ai/v2/docs/skills
- OpenCode V2 permissions: https://opencode.ai/v2/docs/permissions
- OpenCode V2 policies: https://opencode.ai/v2/docs/policies/
- OpenCode reload command: https://opencode.ai/v2/docs/cli/commands/
