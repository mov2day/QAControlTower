import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { E2E_REPO, E2E_SKILL } from './fixture'
import { E2E_TOKEN } from '../playwright.config'

test.describe.configure({ mode: 'serial' })

const readDeployed = <T>(file: string): T =>
  JSON.parse(readFileSync(join(E2E_REPO, '.opencode', file), 'utf8')) as T

async function openRepository(page: Page) {
  await page.goto('/')
  await page
    .locator('.repositories')
    .getByRole('button', { name: /governed-shop/ })
    .click()
  // The first time, the person chooses a runtime before anything is created.
  const govern = page.getByRole('dialog', { name: 'Govern governed-shop' })
  const header = page.locator('.binding-header h2')
  await expect(govern.or(header)).toBeVisible()
  if (await govern.isVisible()) {
    await govern.getByRole('button', { name: 'Govern with OpenCode' }).click()
  }
  await expect(header).toHaveText('governed-shop')
}

/** Publishing goes through a dialog that lists what will be written. */
async function publish(page: Page) {
  await page.locator('.header-actions').getByRole('button', { name: 'Publish and enforce' }).click()
  await page
    .getByRole('dialog', { name: /^Publish to / })
    .getByRole('button', { name: /^Publish (and enforce|anyway)$/ })
    .click()
}

const strip = (page: Page) => page.locator('.status-strip')
const goTab = (page: Page, name: string) => page.getByRole('tab', { name }).click()
const openAdmin = (page: Page) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Admin' }).click()
/** The activity feed is a drawer; open it unless it already is. */
async function activity(page: Page) {
  const toggle = page.getByRole('button', { name: 'Activity', exact: true })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  return page.locator('.audit')
}
const agentSection = (page: Page, name: string) =>
  page
    .getByRole('tablist', { name: /settings$/ })
    .getByRole('tab', { name })
    .click()

const editablePaths = (page: Page) => page.locator('.rules[data-kind="edit"]')

test('binds a discovered repository with the default governed pipeline', async ({ page }) => {
  await openRepository(page)
  await expect(strip(page)).toContainText('Not enforced yet')
  await expect(page.getByRole('button', { name: 'Start run' })).toBeDisabled()
  await expect(page.getByText('Publish the binding and pass verification')).toBeVisible()

  await goTab(page, 'Agents')
  for (const name of [
    'Orchestrator',
    'Research',
    'Planner',
    'Implementer',
    'Executer',
    'Verifier',
    'Reviewer',
    'Web reader',
  ]) {
    await expect(page.locator('nav.tabs').getByRole('button', { name, exact: true })).toBeVisible()
  }

  await goTab(page, 'Gates & budgets')
  for (const stage of ['research', 'plan', 'implement', 'execute', 'verify']) {
    await expect(page.getByLabel(`Auto review ${stage}`)).toBeChecked()
  }

  await expect(page.getByLabel('Review mode for research')).toHaveValue('off')
  await expect(page.getByLabel('Review mode for plan')).toHaveValue('blocking')
  await expect(page.getByLabel('Review mode for implement')).toHaveValue('blocking')
  await expect(page.getByLabel('Review mode for execute')).toHaveValue('off')
  await expect(page.getByLabel('Review mode for verify')).toHaveValue('blocking')

  // The selection (and the tab) live in the URL, so a reload lands on the same place.
  await expect(page).toHaveURL(/\/bindings\/bnd_.*tab=gates/)
  await page.reload()
  await expect(page.locator('.binding-header h2')).toHaveText('governed-shop')
})

test('configures skills, authority and gates, and persists them', async ({ page }) => {
  await openRepository(page)
  await goTab(page, 'Agents')
  await page.locator('nav.tabs').getByRole('button', { name: 'Implementer', exact: true }).click()

  const skill = page.getByRole('checkbox', { name: new RegExp(E2E_SKILL) })
  await skill.check()
  await expect(skill).toBeChecked()

  await agentSection(page, 'Access rules')
  const edit = editablePaths(page)
  await edit.getByLabel('New editable paths rule').fill('tests/generated/**')
  await edit.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(
    edit.locator('.rule-row .pattern').getByText('tests/generated/**', { exact: true }),
  ).toBeVisible()
  await edit.getByRole('button', { name: 'Remove src/**' }).click()
  await expect(edit.locator('.rule-row .pattern').getByText('src/**', { exact: true })).toHaveCount(0)

  await goTab(page, 'Gates & budgets')
  await page.getByLabel('Review mode for execute').selectOption('blocking')
  await expect(page.getByLabel('Review mode for execute')).toHaveValue('blocking')

  await page.getByLabel('Sensitive paths').fill('src/checkout/**')
  await page.locator('.sensitive-paths').getByRole('button', { name: 'Add' }).click()
  await expect(page.locator('.sensitive-paths').getByText('src/checkout/**')).toBeVisible()

  await page.reload()
  await openRepository(page)
  await goTab(page, 'Gates & budgets')
  await expect(page.locator('.sensitive-paths').getByText('src/checkout/**')).toBeVisible()
  await expect(
    page.getByRole('checkbox', {
      name: 'Require review when an existing test assertion is removed or rewritten',
    }),
  ).toBeChecked()
  await expect(page.getByLabel('Review mode for execute')).toHaveValue('blocking')
  await goTab(page, 'Agents')
  await page.locator('nav.tabs').getByRole('button', { name: 'Implementer', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: new RegExp(E2E_SKILL) })).toBeChecked()
  await agentSection(page, 'Access rules')
  await expect(
    editablePaths(page).locator('.rule-row .pattern').getByText('tests/generated/**', { exact: true }),
  ).toBeVisible()
})

test('access rules say where each rule comes from, what it matches and what is risky', async ({ page }) => {
  await openRepository(page)
  await goTab(page, 'Agents')
  await page.locator('nav.tabs').getByRole('button', { name: 'Implementer', exact: true }).click()
  await agentSection(page, 'Access rules')
  const edit = editablePaths(page)

  // A plain-language summary and the Tower's own protections, which cannot be edited.
  await expect(edit.locator('.rules-summary')).toContainText(
    'Can edit 2 allowed patterns: tests/**, tests/generated/**',
  )
  // The second pattern is already covered by the first, and the editor says so.
  await expect(edit.locator('.rule-row').filter({ hasText: 'tests/generated/**' })).toContainText(
    'covered by tests/**',
  )
  await edit.locator('.rule-group.builtin summary').click()
  await expect(edit.locator('.rule-group.builtin')).toContainText('.git/**')
  await expect(edit.locator('.rule-group.builtin').getByRole('button')).toHaveCount(0)

  // Patterns are checked against the real repository as they are added.
  const add = async (pattern: string) => {
    await edit.getByLabel('New editable paths rule').fill(pattern)
    await edit.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(edit.locator('.rule-row .pattern').getByText(pattern, { exact: true })).toBeVisible()
  }
  await add('nowhere/**')
  await expect(edit.locator('.rule-row').filter({ hasText: 'nowhere/**' })).toContainText('no files yet')
  await add('src/*')
  await expect(edit.locator('.findings')).toContainText('Use "src/**" to include subfolders')

  // The worst patterns need a typed confirmation.
  page.once('dialog', (dialog) => dialog.dismiss())
  await edit.getByLabel('New editable paths rule').fill('**')
  await edit.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(edit.locator('.rule-row .pattern').getByText('**', { exact: true })).toHaveCount(0)
  page.once('dialog', (dialog) => dialog.accept('EVERYTHING'))
  await edit.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(
    edit.locator('.rule-row').filter({ has: page.locator('.pattern', { hasText: /^\*\*$/ }) }),
  ).toContainText('very broad')
  await edit.getByRole('button', { name: 'Remove **' }).click()
  await expect(edit.locator('.rule-row .pattern').getByText('**', { exact: true })).toHaveCount(0)

  // Pick a real folder instead of typing a glob.
  await edit.getByRole('button', { name: 'Choose from the repository' }).click()
  await edit.getByRole('button', { name: 'Use src/**' }).click()
  await expect(
    edit.locator('.rule-row').filter({ has: page.locator('.pattern', { hasText: /^src\/\*\*$/ }) }),
  ).toContainText('1 file')

  // Try a path against what is saved: the rule that decided is named.
  await edit.getByLabel('Try a path').fill('.git/config')
  await edit.getByRole('button', { name: 'Try a path' }).click()
  await expect(edit.getByRole('status')).toContainText('Denied')
  await edit.getByLabel('Try a path').fill('src/cart.js')
  await edit.getByRole('button', { name: 'Try a path' }).click()
  await expect(edit.getByRole('status')).toContainText('Allowed')

  // Restore the rules the later tests expect.
  for (const pattern of ['nowhere/**', 'src/*', 'src/**']) {
    await edit.getByRole('button', { name: `Remove ${pattern}`, exact: true }).click()
  }
  await expect(edit.locator('.rules-summary')).toContainText(
    'Can edit 2 allowed patterns: tests/**, tests/generated/**',
  )

  // A repository-wide rule is written once and shows up under every agent.
  await goTab(page, 'Gates & budgets')
  const baseline = page.locator('.baseline')
  const neverEdit = baseline.locator('.baseline-list').filter({ hasText: 'Never editable' })
  await neverEdit.getByLabel('Add to never editable').fill('migrations/**')
  await neverEdit.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(baseline.locator('.rule-row').filter({ hasText: 'migrations/**' })).toBeVisible()
  await goTab(page, 'Agents')
  await page.locator('nav.tabs').getByRole('button', { name: 'Planner', exact: true }).click()
  await agentSection(page, 'Access rules')
  await expect(editablePaths(page).locator('.rule-group.baseline')).toContainText('migrations/**')
  await goTab(page, 'Gates & budgets')
  await page.locator('.baseline').getByRole('button', { name: 'Remove migrations/**' }).click()
})

test('refuses to publish until the reviewer has its own model', async ({ page }) => {
  await openRepository(page)
  await publish(page)
  await expect(page.getByRole('alert')).toContainText('Choose a model for the Reviewer agent', {
    timeout: 30_000,
  })
  await expect(strip(page)).toContainText('Not enforced yet')

  await goTab(page, 'Agents')
  await page.locator('nav.tabs').getByRole('button', { name: 'Reviewer', exact: true }).click()
  const model = page.locator('#model-reviewer')
  await expect(model.locator('option').nth(1)).toBeAttached({ timeout: 60_000 })
  await model.selectOption({ index: 1 })
  await expect(model).not.toHaveValue('')
})

test('publishes, verifies effective permissions, and writes the runtime bundle', async ({ page }) => {
  await openRepository(page)
  await publish(page)

  await expect(strip(page)).toContainText('Published as v1', { timeout: 90_000 })
  await expect(strip(page)).toContainText('Checked against OpenCode')

  await goTab(page, 'Checks')
  const verification = page.locator('section.verification')
  await expect(verification.getByText('verified', { exact: true })).toBeVisible()
  await expect(verification.locator('details.agent-report')).toHaveCount(8)
  await expect((await activity(page)).getByText('Policy v1 published to governed-shop')).toBeVisible()

  const config = readDeployed<{
    default_agent: string
    agent: Record<string, { mode: string; model?: string; permission: Record<string, unknown> }>
  }>('opencode.json')
  expect(config.default_agent).toBe('orchestrator')
  expect(config.agent.orchestrator.mode).toBe('primary')
  expect(config.agent.implementer.mode).toBe('subagent')
  expect(config.agent.reviewer.model).toBeTruthy()
  expect(config.agent.research.permission.webfetch).toBe('deny')
  expect(config.agent['web-reader'].permission.read).toBe('deny')
  const implementer = config.agent.implementer.permission
  expect(implementer.skill).toEqual({ '*': 'deny', [E2E_SKILL]: 'allow' })
  expect(implementer.edit).toMatchObject({ '*': 'deny', 'tests/generated/**': 'allow' })
  expect(implementer.edit).not.toHaveProperty('src/**')
  expect(config.agent.research.permission.edit).toBe('deny')

  // The policy the plugin enforces is signed and expires, and its secret is not in git.
  const policy = readDeployed<{ bundle: { signature: string; expiresAt: string; mode: string } }>(
    'control-tower.policy.json',
  )
  expect(policy.bundle.signature).toMatch(/^[0-9a-f]{64}$/)
  expect(Date.parse(policy.bundle.expiresAt)).toBeGreaterThan(Date.now())
  expect(policy.bundle.mode).toBe('fail-closed')
  expect(readDeployed<{ secret: string }>('control-tower/secret.json').secret).toMatch(/^[0-9a-f]{64}$/)
  await expect(strip(page)).toContainText('Signed, renews in')
  await expect(strip(page).getByRole('status')).toContainText('Ready.')

  await goTab(page, 'Overview')
  const task = page.getByPlaceholder('Describe the task for the pipeline')
  await task.fill('short')
  await expect(page.getByRole('button', { name: 'Start run' })).toBeDisabled()
  await task.fill('Write a test for total() in src/cart.js')
  await expect(page.getByRole('button', { name: 'Start run' })).toBeEnabled()
})

test('versions an instruction edit as a draft and shows its diff', async ({ page }) => {
  await openRepository(page)
  await goTab(page, 'Agents')
  await page.locator('nav.tabs').getByRole('button', { name: 'Reviewer', exact: true }).click()
  await agentSection(page, 'Instruction')
  const prompt = page.getByLabel('System instruction')
  await prompt.fill((await prompt.inputValue()) + '\nAlways cite the line number.')

  const history = page.locator('.instruction-history')
  await expect(history).toContainText('v2')
  await expect(history).toContainText('draft')

  await history.getByText('2 revisions').click()
  await history.getByRole('button', { name: 'v2' }).click()
  await expect(history.getByLabel('Changes in v2')).toContainText('+ Always cite the line number.')

  // One person authored it, and approval by a second person is not required by default.
  await expect(strip(page)).toContainText('1 instruction change needs approval')
  // Edits are saved at once but not enforced until published, and the strip says so.
  await expect(strip(page)).toContainText('Unpublished changes')
  await history.getByRole('button', { name: 'Approve change' }).click()
  await expect(history).toContainText('approved')
  await expect(strip(page)).toContainText('Instructions approved')
})

test('revokes a single skill, republishes, and blocks reselecting it', async ({ page }) => {
  await openRepository(page)
  await goTab(page, 'Skills & tools')
  const governance = page.locator('.skill-governance')

  page.once('dialog', (dialog) => dialog.accept('Skill content failed security review'))
  await governance.getByRole('button', { name: `Revoke ${E2E_SKILL}` }).click()

  await expect(strip(page)).toContainText('Published as v2', { timeout: 90_000 })
  await expect(governance.getByText('revoked: Skill content failed security review')).toBeVisible()
  await expect((await activity(page)).getByText(`Skill ${E2E_SKILL} revoked for governed-shop`)).toBeVisible()
  await goTab(page, 'Checks')
  await expect(page.locator('section.verification').getByText('verified', { exact: true })).toBeVisible()

  await goTab(page, 'Agents')
  await page.locator('nav.tabs').getByRole('button', { name: 'Implementer', exact: true }).click()
  const checkbox = page.getByRole('checkbox', { name: new RegExp(E2E_SKILL) })
  await expect(checkbox).toBeDisabled()
  await expect(checkbox).not.toBeChecked()

  const config = readDeployed<{ agent: Record<string, { permission: Record<string, unknown> }> }>(
    'opencode.json',
  )
  expect(config.agent.implementer.permission.skill).toEqual({ '*': 'deny', [E2E_SKILL]: 'deny' })
  expect(readDeployed<{ revokedSkills: string[] }>('control-tower.policy.json').revokedSkills).toEqual([
    E2E_SKILL,
  ])

  await goTab(page, 'Skills & tools')
  page.once('dialog', (dialog) => dialog.accept('Reviewed and re-approved by QA'))
  await governance.getByRole('button', { name: `Restore ${E2E_SKILL}` }).click()
  await expect(
    (await activity(page)).getByText(`Skill ${E2E_SKILL} restored for governed-shop`),
  ).toBeVisible()
  // Restoring does not re-enable anything until it is selected and published again.
  await expect(strip(page)).toContainText('Published as v2')
  await goTab(page, 'Agents')
  await page.locator('nav.tabs').getByRole('button', { name: 'Implementer', exact: true }).click()
  await expect(checkbox).toBeEnabled()
  await expect(checkbox).not.toBeChecked()
})

test('organisation policy narrows a repository only once it is published again', async ({ page }) => {
  await openRepository(page)
  await openAdmin(page)
  const org = page.locator('.org-policy')
  await org.locator('summary').click()
  await org.getByLabel('Never editable').fill('infra/**')
  await org.getByLabel('Allowed network hosts').fill('staging.example.test')
  await org.getByRole('button', { name: 'Save organisation policy' }).click()
  // Saved once the button has nothing left to save; then back to the repository it affects.
  await expect(org.getByRole('button', { name: 'Save organisation policy' })).toBeDisabled()

  await openRepository(page)
  const stale = strip(page).getByRole('status').filter({ hasText: 'organisation policy changed' })
  await expect(stale).toBeVisible()
  await page.getByPlaceholder('Describe the task for the pipeline').fill('Write a test for total()')
  await expect(page.getByRole('button', { name: 'Start run' })).toBeDisabled()

  await publish(page)
  await expect(stale).toHaveCount(0, { timeout: 90_000 })
  await expect(page.getByRole('button', { name: 'Start run' })).toBeEnabled()

  const config = readDeployed<{ agent: Record<string, { permission: Record<string, unknown> }> }>(
    'opencode.json',
  )
  expect(config.agent.implementer.permission.edit).toMatchObject({ 'infra/**': 'deny' })
  expect(config.agent['web-reader'].permission.webfetch).toBe('allow')
  expect(
    readDeployed<{ agents: Record<string, { webfetch: { allow: string[] } }> }>('control-tower.policy.json')
      .agents['web-reader'].webfetch.allow,
  ).toEqual(['https://staging.example.test/*'])
})

test('policy dry run answers what an agent could do without running anything', async ({ page }) => {
  await openRepository(page)
  await goTab(page, 'Checks')
  const probe = page.locator('.probe-panel')
  await probe.locator('summary').click()
  await probe.getByLabel('Probe agent').selectOption({ label: 'Implementer' })
  await probe.getByLabel('Probe action').selectOption({ label: 'Write a file' })

  await probe.getByLabel('Probe target').fill('tests/generated/cart.spec.ts')
  await probe.getByRole('button', { name: 'Check' }).click()
  await expect(probe.getByRole('status')).toContainText('Allowed')

  // Denied by the organisation policy set in the previous test, even though the repository allows tests/**.
  await probe.getByLabel('Probe target').fill('infra/deploy.yml')
  await probe.getByRole('button', { name: 'Check' }).click()
  await expect(probe.getByRole('status')).toContainText('Denied')

  await probe.getByLabel('Probe action').selectOption({ label: 'Run a command' })
  await probe.getByLabel('Probe target').fill('git push origin main')
  await probe.getByRole('button', { name: 'Check' }).click()
  await expect(probe.getByRole('status')).toContainText('Denied')
})

test('bulk rollout republishes every repository the organisation policy has left behind', async ({
  page,
}) => {
  await page.goto('/')
  await openAdmin(page)
  const org = page.locator('.org-policy')
  await org.locator('summary').click()
  await org.getByLabel('Never readable').fill('**/customer-data/**')
  await org.getByRole('button', { name: 'Save organisation policy' }).click()

  const rollout = page.getByRole('region', { name: 'Rollout' })
  await expect(rollout).toContainText('governed-shop: organisation policy changed')
  await rollout.getByRole('button', { name: /Republish 1 repository/ }).click()
  await expect(rollout.locator('.outcomes .ok')).toContainText('governed-shop: published v', {
    timeout: 90_000,
  })
  await expect(rollout).not.toContainText('organisation policy changed')

  const config = readDeployed<{ agent: Record<string, { permission: Record<string, unknown> }> }>(
    'opencode.json',
  )
  expect(config.agent.research.permission.read).toMatchObject({ '**/customer-data/**': 'deny' })
})

test('learns from the repository, then an owner approves a memory entry', async ({ page }) => {
  await openRepository(page)
  await goTab(page, 'Gates & budgets')
  const panel = page.getByRole('region', { name: 'Repo memory' })
  await expect(panel).toContainText('Nothing learned yet')
  await panel.getByRole('button', { name: 'Scan repository' }).click()
  await expect(panel).toContainText('1 found, 1 new for review')
  const entry = panel.getByRole('listitem').filter({ hasText: 'node --test' })
  await expect(entry).toContainText('proposed')
  await entry.getByRole('button', { name: 'Approve' }).click()
  await expect(entry).toContainText('approved')
  await page.goto('/repositories')
  await expect(page.getByText('memory 1 approved, 0 to review')).toBeVisible()
})

test('revokes the binding with a reason and flips the in-repo policy', async ({ page }) => {
  await openRepository(page)

  page.once('dialog', (dialog) => dialog.accept('Retired by the e2e suite'))
  await page.getByRole('button', { name: 'Revoke', exact: true }).click()

  await expect(strip(page)).toContainText('Revoked')
  await expect(page.locator('.banner.warn')).toContainText('Retired by the e2e suite')
  await expect(page.getByRole('button', { name: 'Publish and enforce' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Start run' })).toBeDisabled()
  await expect((await activity(page)).getByText('Binding revoked for governed-shop')).toBeVisible()

  expect(readDeployed<{ revoked: boolean }>('control-tower.policy.json').revoked).toBe(true)
})

test('reinstates a revoked binding only through request and approval, then needs a fresh publish', async ({
  page,
}) => {
  await openRepository(page)
  const panel = page.locator('.reinstatement')
  await panel.getByLabel('Reason to reinstate').fill('Skill replaced with a reviewed version')
  await panel.getByRole('button', { name: 'Request reinstatement' }).click()
  await expect(panel).toContainText('asked to reinstate this binding')

  await panel.getByLabel('Approval note').fill('Checked the new skill, approved')
  await panel.getByRole('button', { name: 'Approve reinstatement' }).click()

  await expect(strip(page)).toContainText('Not enforced yet')
  await expect((await activity(page)).getByText('Reinstatement approved for governed-shop')).toBeVisible()
  // The repository still enforces "revoked" until it is published again.
  expect(readDeployed<{ revoked: boolean }>('control-tower.policy.json').revoked).toBe(true)

  await publish(page)
  await expect(strip(page)).toContainText('Published as v', { timeout: 90_000 })
  expect(readDeployed<{ revoked: boolean }>('control-tower.policy.json').revoked).toBe(false)
})

test('emergency deny stops the organisation and is lifted with a reason', async ({ page }) => {
  await openRepository(page)
  await openAdmin(page)
  const panel = page.locator('.emergency')
  await panel.getByLabel('Reason for the emergency deny').fill('Suspected prompt injection campaign')
  const deny = panel.getByRole('button', { name: 'Deny all agents' })
  await expect(deny).toBeDisabled()
  await panel.getByLabel('Type DENY ALL to confirm').fill('DENY ALL')
  await deny.click()

  await expect(page.getByRole('alert').filter({ hasText: 'EMERGENCY DENY in force' })).toBeVisible()
  // The signed policy in the repository now carries the org-wide deny and no longer expires.
  await expect
    .poll(() =>
      readDeployed<{ orgDeny?: { reason: string }; bundle: { expiresAt: string | null } }>(
        'control-tower.policy.json',
      ),
    )
    .toMatchObject({
      orgDeny: { reason: 'Suspected prompt injection campaign' },
      bundle: { expiresAt: null },
    })

  await panel.getByLabel('Reason to lift the emergency deny').fill('Campaign contained, sources removed')
  await panel.getByRole('button', { name: 'Lift emergency deny' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'EMERGENCY DENY in force' })).toHaveCount(0)
  await expect
    .poll(() => readDeployed<{ orgDeny?: unknown }>('control-tower.policy.json').orgDeny)
    .toBeUndefined()
})

test.describe('sign-in', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('asks for a token, rejects a wrong one and accepts the admin token', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()

    await page.getByLabel('API token').fill('ct_wrong')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('alert')).toContainText('not accepted')

    await page.getByLabel('API token').fill(E2E_TOKEN)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.locator('.whoami')).toContainText('admin')
    await expect((await activity(page)).locator('.integrity')).toContainText('Log verified')

    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  })
})

test('governs a repository with Claude Code after choosing it, and shows what that runtime guarantees', async ({
  page,
}) => {
  await page.goto('/')
  await page
    .locator('.repositories')
    .getByRole('button', { name: /claude-shop/ })
    .click()
  const govern = page.getByRole('dialog', { name: 'Govern claude-shop' })
  await expect(govern.getByRole('radio')).toHaveCount(3)
  await govern.getByRole('radio', { name: /Claude Code/ }).check()
  await govern.getByRole('button', { name: 'Govern with Claude Code' }).click()
  await expect(page.locator('.binding-header h2')).toHaveText('claude-shop')

  await goTab(page, 'Runtime')
  const guarantees = page.getByRole('region', { name: 'What Claude Code guarantees here' })
  await expect(guarantees.getByRole('row')).toHaveCount(12)
  // Only a verified guarantee is called enforced; G8 is a static check, so it is configured.
  const g8 = guarantees.getByRole('row').filter({ hasText: 'G8' })
  await expect(g8).not.toContainText('Enforced')
  await expect(g8).toContainText('Configured')
  await expect(guarantees).toContainText('What can still happen')

  await page.locator('.header-actions').getByRole('button', { name: 'Publish and enforce' }).click()
  const dialog = page.getByRole('dialog', { name: 'Publish to claude-shop' })
  await expect(dialog).toContainText('.claude/settings.json')
  await expect(dialog).toContainText('merged')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
})
