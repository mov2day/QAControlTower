import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { AuditEvent, Evidence, Run, State } from '../src/types.js'

const cartSpec = `import { test, expect } from '@playwright/test'

test('signed-in customer can remove a cart item and total updates', async ({ page }) => {
  await page.goto('/cart')
  await page.getByRole('button', { name: 'Add Alpine mug' }).click()
  await page.getByRole('button', { name: 'Add Canvas tote' }).click()
  await page.getByRole('button', { name: 'Remove Alpine mug' }).click()
  await expect(page.getByTestId('cart-line')).toContainText('Canvas tote')
  await expect(page.getByTestId('order-total')).toHaveText('€24.00')
})
`

export const event = (state: State, input: Omit<AuditEvent, 'id' | 'at' | 'policyVersion' | 'correlationId'>): AuditEvent => ({
  ...input, id: `evt_${crypto.randomUUID().slice(0, 8)}`, at: new Date().toISOString(), policyVersion: state.policy.version,
  correlationId: `corr_${crypto.randomUUID().slice(0, 8)}`,
})

export async function completeFixture(state: State, actor: string): Promise<Run> {
  const id = `run_${crypto.randomUUID().slice(0, 10)}`
  const workspace = resolve('data', 'isolated-runs', id)
  const spec = join(workspace, 'tests', 'generated', 'cart-remove-item.spec.ts')
  await mkdir(join(workspace, 'tests', 'generated'), { recursive: true })
  await writeFile(spec, cartSpec, 'utf8')
  const timeline: AuditEvent[] = [
    event(state, { actor: 'runtime', role: 'runtime', runId: id, kind: 'system', title: 'Task accepted', detail: 'Cart removal test-generation task accepted.' }),
    event(state, { actor: 'runtime', role: 'runtime', runId: id, kind: 'allow', title: 'Policy bundle verified', detail: 'Ed25519 signature, SHA-256 hash, and expiry are valid.', ruleId: 'POLICY-SIGNATURE-VERIFY' }),
    event(state, { actor: 'runtime', role: 'runtime', runId: id, kind: 'allow', title: 'Selected skills mounted', detail: 'Exactly three approved skills were exposed.', ruleId: 'SKILL-MOUNT-ALLOWLIST' }),
    event(state, { actor: 'runtime', role: 'runtime', runId: id, kind: 'approval', title: 'Plan approved', detail: 'Plan v1: add two fixtures, remove one, assert remaining item and total.' }),
    event(state, { actor: 'runtime', role: 'runtime', runId: id, kind: 'allow', title: 'Generated test written', detail: 'Canonical target tests/generated/cart-remove-item.spec.ts', ruleId: 'PATH-EDIT-GENERATED-ONLY' }),
    event(state, { actor: 'runtime', role: 'runtime', runId: id, kind: 'allow', title: 'Allowlisted command executed', detail: 'npm run test:e2e -- cart-remove-item exited 0.', ruleId: 'SHELL-CART-REMOVE-ONLY' }),
    event(state, { actor: 'runtime', role: 'runtime', runId: id, kind: 'review', title: 'Verifier completed', detail: 'Deterministic command result and raw evidence are available; checkout assertion requires human review.' }),
  ]
  const evidence: Evidence = {
    diff: `A  tests/generated/cart-remove-item.spec.ts\n+${cartSpec}`, command: 'npm run test:e2e -- cart-remove-item', exitStatus: 0,
    trace: `trace://${id}/cart-remove-item.zip`, logs: ['[adapter] bundle verified', '[runner] isolated workspace created', '[playwright] 1 passed (1.2s)'],
    reviewerVerdict: 'REVIEW REQUIRED — checkout assertion changed; QA reviewer must approve.', mountedSkills: state.profile.skills,
  }
  return { id, status: 'review_required', task: 'Generate and run cart-removal Playwright test', startedAt: new Date().toISOString(), policyVersion: state.policy.version, profileVersion: state.profile.version, events: timeline, evidence }
}

export function denialRun(state: State, actor: string, type: 'source' | 'skill' | 'command'): Run {
  const id = `run_${crypto.randomUUID().slice(0, 10)}`
  const details = {
    source: ['Write denied', 'Canonical target src/cart/pricing.ts is outside tests/generated/**.', 'PATH-EDIT-GENERATED-ONLY'],
    skill: ['Skill load denied', 'release-management is absent from the mounted skill catalogue.', 'SKILL-MOUNT-ALLOWLIST'],
    command: ['Command denied', 'git push is not the exact allowlisted test command.', 'SHELL-CART-REMOVE-ONLY'],
  } as const
  const [title, detail, ruleId] = details[type]
  const denied = event(state, { actor, role: 'runtime', runId: id, kind: 'deny', title, detail, ruleId })
  return { id, status: 'denied', task: `Controlled policy violation: ${type}`, startedAt: new Date().toISOString(), policyVersion: state.policy.version, profileVersion: state.profile.version, events: [denied] }
}

export function activeRun(state: State): Run {
  const id = `run_${crypto.randomUUID().slice(0, 10)}`
  const accepted = event(state, { actor: 'runtime', role: 'runtime', runId: id, kind: 'system', title: 'Task accepted', detail: 'Isolated runner allocated and waiting at the approval gate.' })
  return { id, status: 'running', task: 'Active isolated cart-removal fixture', startedAt: new Date().toISOString(), policyVersion: state.policy.version, profileVersion: state.profile.version, events: [accepted] }
}

export function escalationRun(state: State, type: 'timeout' | 'repairs'): Run {
  const id = `run_${crypto.randomUUID().slice(0, 10)}`
  const isTimeout = type === 'timeout'
  const title = isTimeout ? 'Execution budget exceeded' : 'Repair budget exhausted'
  const detail = isTimeout ? 'Runner stopped at the 10-minute policy limit; partial logs retained.' : 'Two repair attempts completed without a passing result; human review is required.'
  const kind = isTimeout ? 'timeout' : 'review'
  const events = [
    event(state, { actor: 'runtime', role: 'runtime', runId: id, kind: 'system', title: 'Task accepted', detail: 'Isolated test runner allocated.' }),
    event(state, { actor: 'runtime', role: 'runtime', runId: id, kind, title, detail, ruleId: isTimeout ? 'BUDGET-MAX-RUN-MINUTES' : 'BUDGET-MAX-REPAIRS' }),
    event(state, { actor: 'runtime', role: 'runtime', runId: id, kind: 'review', title: 'Human review requested', detail: 'Raw evidence and the policy decision are available before any further action.' }),
  ]
  return { id, status: 'review_required', task: isTimeout ? 'Controlled timeout fixture' : 'Controlled repair-exhaustion fixture', startedAt: new Date().toISOString(), policyVersion: state.policy.version, profileVersion: state.profile.version, events, evidence: { diff: '', command: 'npm run test:e2e -- cart-remove-item', exitStatus: isTimeout ? 124 : 1, trace: `trace://${id}/partial.zip`, logs: [detail], reviewerVerdict: 'REVIEW REQUIRED — automatic execution stopped at its policy budget.', mountedSkills: state.profile.skills } }
}
