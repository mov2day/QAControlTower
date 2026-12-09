// Named to sort before control-tower.spec.ts: that spec ends with an emergency deny, which (correctly) stops every active run, including the seeded one.
import { expect, test } from '@playwright/test'
import { E2E_INSPECTOR_RUN } from './fixture'

test.describe.configure({ mode: 'serial' })

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

test('follows a run from its timeline to the denial, the rule and the failing command', async ({ page }) => {
  await page.goto(`/runs/${E2E_INSPECTOR_RUN}`)
  await expect(
    page.getByRole('heading', { name: 'Make the cart total ignore expired coupons' }),
  ).toBeVisible()
  const overview = page.getByRole('region', { name: 'Run overview' })
  await expect(overview).toContainText('c0ffeec0ffee')
  await expect(overview).toContainText('1 incomplete')

  const timeline = page.getByRole('listbox', { name: 'Trace events' })
  await expect(timeline.getByRole('option', { name: /edit denied/ })).toBeVisible()
  await expect(timeline.getByText('exit 1')).toBeVisible()
  await expect(timeline.getByText('incomplete').first()).toBeVisible()

  await timeline.getByRole('option', { name: /edit denied/ }).click()
  const details = page.getByRole('region', { name: 'Event details' })
  await expect(details).toContainText('PATH-DENIED')
  await expect(details).toContainText('not a re-evaluation')
  await expect(page).toHaveURL(/event=/)
})

test('a deep link survives a reload, and the keyboard moves through events', async ({ page }) => {
  await page.goto(`/runs/${E2E_INSPECTOR_RUN}`)
  const timeline = page.getByRole('listbox', { name: 'Trace events' })
  await timeline.getByRole('option').first().focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  const selectedUrl = page.url()
  expect(selectedUrl).toMatch(/event=/)
  await page.reload()
  await expect(page).toHaveURL(selectedUrl)
  await expect(page.getByRole('region', { name: 'Event details' })).toBeVisible()
  await expect(page.locator('[role="option"][aria-selected="true"]')).toHaveCount(1)
})

test('narrows to what needs attention and keeps the filter in the address', async ({ page }) => {
  await page.goto(`/runs/${E2E_INSPECTOR_RUN}`)
  const timeline = page.getByRole('listbox', { name: 'Trace events' })
  await expect(timeline.getByRole('option').first()).toBeVisible()
  const all = await timeline.getByRole('option').count()
  const attention = page
    .getByRole('form', { name: 'Timeline filters' })
    .getByLabel('Only what needs attention')
  await attention.click()
  await expect(attention).toBeChecked()
  await expect(page).toHaveURL(/attention=1/)
  await expect.poll(async () => timeline.getByRole('option').count()).toBeLessThan(all)
})

test('shows the superseded attempt next to the current one', async ({ page }) => {
  await page.goto(`/runs/${E2E_INSPECTOR_RUN}`)
  await expect(page.getByText(/replaced by repair/)).toBeVisible()
  await page.getByText(/Execute attempt 1/).click()
  await page.locator('.attempt.superseded').getByText('Output', { exact: true }).click()
  await expect(page.getByText('first attempt output')).toBeVisible()
})

test('imports a report and an attachment, then shows the failure with what is observed', async ({ page }) => {
  await page.goto(`/runs/${E2E_INSPECTOR_RUN}`)
  await page.getByRole('tab', { name: 'Test evidence' }).click()
  await page.getByRole('tab', { name: 'Imports' }).click()
  const form = page.getByRole('form', { name: 'Import test results' })
  await form.getByLabel('Format').selectOption('generic')
  await form.getByLabel('Attempt').selectOption({ label: 'Execute #2 — current' })
  const report = {
    schema: 1,
    framework: 'my-runner',
    tests: [
      {
        suite: 'cart',
        name: 'ignores expired coupons',
        status: 'failed',
        error: { message: 'expect(total).toBe(90)' },
        attachments: [{ name: 'screenshot', path: 'out/coupon.png' }],
      },
      { suite: 'cart', name: 'adds items', status: 'passed' },
    ],
  }
  await form.getByLabel('Report file').setInputFiles({
    name: 'report.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(report)),
  })
  await form
    .getByLabel(/Attachments/)
    .setInputFiles({ name: 'coupon.png', mimeType: 'image/png', buffer: PNG })
  await form.getByRole('button', { name: 'Import' }).click()
  await expect(page.getByText(/Imported 2 result\(s\)/)).toBeVisible()

  await page.getByRole('tab', { name: 'Failures' }).click()
  const assertion = page.getByRole('region', { name: 'Test assertion' })
  await expect(assertion).toContainText('ignores expired coupons')
  await expect(assertion).toContainText('Observed')

  await page.getByRole('tab', { name: 'Artifacts' }).click()
  await expect(page.getByRole('cell', { name: /coupon\.png/ })).toBeVisible()
  await page.getByRole('button', { name: 'View' }).first().click()
  await expect(page.getByRole('img', { name: 'coupon.png' })).toBeVisible()
})

test('the command run is an execution failure until a test report explains it, and the run outcome is unchanged', async ({
  page,
}) => {
  await page.goto(`/runs/${E2E_INSPECTOR_RUN}`)
  await expect(page.getByRole('region', { name: 'Run overview' })).toContainText('awaiting review')
  await page.getByRole('tab', { name: 'Test evidence' }).click()
  await expect(page.getByRole('region', { name: 'Agent execution' })).toContainText('exited with code 1')
})

test('a reason is required to reject, and rejecting ends the run', async ({ page }) => {
  await page.goto(`/runs/${E2E_INSPECTOR_RUN}`)
  const controls = page.getByRole('region', { name: 'Run controls' })
  await controls.getByRole('button', { name: 'Reject and stop' }).click()
  await expect(controls.getByRole('alert')).toContainText('reason')
  await controls.getByRole('textbox', { name: /Reason/ }).fill('Coupon logic is still wrong')
  await controls.getByRole('button', { name: 'Reject and stop' }).click()
  await expect(page.getByRole('region', { name: 'Run overview' })).toContainText('failed')
  await expect(controls.getByText('Coupon logic is still wrong')).toBeVisible()
})

test('audit search finds the run’s events and opens the run', async ({ page }) => {
  await page.goto('/audit')
  await page
    .getByRole('form', { name: 'Audit filters' })
    .getByLabel('Run', { exact: true })
    .fill(E2E_INSPECTOR_RUN)
  await expect(page.getByText(/matching event/)).toContainText(/[1-9]/)
  await expect(page.getByRole('region', { name: 'Audit verification' })).toContainText('Chain verified')
  await page
    .getByRole('link', { name: new RegExp(`Open run ${E2E_INSPECTOR_RUN}`) })
    .first()
    .click()
  await expect(page).toHaveURL(new RegExp(`/runs/${E2E_INSPECTOR_RUN}`))
})

test('shows the repo memory a run was shown on its policy snapshot', async ({ page }) => {
  await page.goto(`/runs/${E2E_INSPECTOR_RUN}`)
  await page.getByRole('tab', { name: 'Policy snapshot' }).click()
  const snapshot = page.locator('.snapshot')
  await expect(snapshot).toContainText('Repo memory')
  await expect(snapshot).toContainText('1 approved entry shown')
})
