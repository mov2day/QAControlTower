import { expect, test } from '@playwright/test'

test('repository owner can run the controlled fixture and inspect evidence', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText('storefront-web')).toBeVisible()
  await page.getByRole('button', { name: /run cart-removal fixture/i }).click()
  await expect(page.getByText(/fixture run complete/i)).toBeVisible()
  await page.getByRole('button', { name: /evidence/i }).click()
  await expect(page.getByText(/generated diff/i)).toBeVisible()
  await expect(page.getByText('REVIEW REQUIRED — checkout assertion changed; QA reviewer must approve.')).toBeVisible()
})

test('controlled source write is denied and visible in the timeline', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /deny source-file write/i }).click()
  await expect(page.getByText(/controlled violation denied/i)).toBeVisible()
  await page.getByRole('button', { name: /evidence/i }).click()
  await expect(page.getByText(/canonical target src\/cart\/pricing.ts/i)).toBeVisible()
})

test('profile revocation stops an active isolated run and prevents a new run', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /create active isolated run/i }).click()
  await expect(page.getByText(/active isolated run created/i)).toBeVisible()
  await page.getByRole('button', { name: /disable generator profile/i }).click()
  await expect(page.getByRole('dialog', { name: /disable profile for storefront-web/i })).toBeVisible()
  await page.getByRole('button', { name: 'Disable profile' }).click()
  await expect(page.getByText(/future runs are denied/i)).toBeVisible()
  await expect(page.getByRole('button', { name: /run cart-removal fixture/i })).toBeDisabled()
})
