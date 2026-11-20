# Playwright patterns for reliable tests

Read the section you need. Follow what the repository already does when it differs.

## Authentication once, not per test
Sign in in a setup project and reuse the stored state:

```ts
// auth.setup.ts
import { test as setup } from '@playwright/test'

setup('authenticate', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel('Email').fill(process.env.E2E_USER!)
  await page.getByLabel('Password').fill(process.env.E2E_PASSWORD!)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL('**/dashboard')
  await page.context().storageState({ path: 'playwright/.auth/user.json' })
})
```

The config gives the test projects `dependencies: ['setup']` and `use: { storageState: 'playwright/.auth/user.json' }`. Keep the state file out of version control. Tests of the sign-in page itself start without stored state: `test.use({ storageState: { cookies: [], origins: [] } })`.

## Fixtures for data and page objects
```ts
import { test as base, expect } from '@playwright/test'

export const test = base.extend<{ cartWithItem: { id: string } }>({
  cartWithItem: async ({ request }, use) => {
    const created = await request.post('/api/carts', { data: { sku: 'MUG-1', quantity: 1 } })
    expect(created.ok()).toBeTruthy()
    const cart = await created.json()
    await use(cart)
    await request.delete(`/api/carts/${cart.id}`) // runs even when the test fails
  },
})
```

- Create data through the API, not the UI: faster and independent of the page under test.
- Use unique values (`test.info().testId`, a timestamp) so parallel workers never collide.

## Waiting without sleeps
| Need | Use |
| --- | --- |
| An element to reach a state | `await expect(locator).toBeVisible()` / `toHaveText` / `toBeEnabled` |
| A request triggered by an action | Start `page.waitForResponse(...)` before the action and await both with `Promise.all` |
| Navigation | `await page.waitForURL('**/orders/*')` or `await expect(page).toHaveURL(...)` |
| A value that settles | `await expect.poll(() => getCount()).toBe(3)` or `await expect(async () => {...}).toPass()` |
| A list to finish loading | `await expect(rows).toHaveCount(5)` |

Never wait on `networkidle` alone, and never call `waitForTimeout`.

## Verifying a write
A success message is not proof. Read the state back:

```ts
await page.getByRole('button', { name: 'Remove' }).click()
await expect(page.getByTestId('cart-row')).toHaveCount(0)
const cart = await (await request.get(`/api/carts/${id}`)).json()
expect(cart.items).toEqual([])
```

## Network control
- Stub a third party or force an error path with `page.route`:

```ts
await page.route('**/api/payments', (route) => route.fulfill({ status: 503, json: { code: 'unavailable' } }))
```

- Stub only what the test is not about. A stubbed body must match the real contract.
- Do not stub the endpoint whose behaviour the test claims to prove.

## Parallelism and isolation
- Each test gets its own browser context. Problems come from shared server-side data, not from the browser.
- `test.describe.configure({ mode: 'serial' })` is a last resort for a true multi-step journey, and its tests still must not hide failures of earlier steps.
- Never leave `test.only` in the code; `forbidOnly` should be on in CI.

## Diagnosing a failure or a flaky test
1. Read the error and the call log under it: it shows what the locator resolved to and what it waited for.
2. Open the trace named in the output (`use: { trace: 'on-first-retry' }` or `retain-on-failure`): compare the DOM snapshot and the network at the failing step.
3. "strict mode violation" means the locator matches several elements: scope it to a row or region, do not add `.first()`.
4. "element intercepts pointer events" means an overlay or animation: wait for the overlay to be hidden.
5. Passes alone but fails in the suite: shared data. Fails only on CI: timing or resources, find what the test raced against.

## Accessibility check
If `@axe-core/playwright` is already a dependency:

```ts
import AxeBuilder from '@axe-core/playwright'

const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
expect(results.violations).toEqual([])
```

Do not add the dependency unless the plan says so.

## Useful assertions
`toHaveText`, `toContainText`, `toHaveValue`, `toHaveCount`, `toHaveAttribute`, `toBeChecked`, `toBeDisabled`, `toHaveURL`, `toHaveTitle`. Use `expect.soft` only to collect several independent checks of one state, never to keep a broken test green.
