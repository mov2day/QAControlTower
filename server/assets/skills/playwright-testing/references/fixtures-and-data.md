# Fixtures, roles, data and objects

Follow what the repository already does when it differs.

## Roles with API login
Log in once per role through the API, store the state, reuse it. Take roles and demo credentials from the project's README or env, never invent them.
```ts
// tests/setup/auth.setup.ts
import { test as setup, expect } from '@playwright/test'
const roles = ['admin', 'manager', 'operator'] as const
for (const role of roles) {
  setup(`authenticate ${role}`, async ({ request }) => {
    const res = await request.post('/api/v1/auth/login', {
      data: { email: process.env[`E2E_${role.toUpperCase()}_EMAIL`], password: process.env[`E2E_${role.toUpperCase()}_PASSWORD`] },
    })
    expect(res.ok()).toBeTruthy()
    await request.storageState({ path: `playwright/.auth/${role}.json` })
  })
}
```
Select a role per file or describe: `test.use({ storageState: 'playwright/.auth/manager.json' })`. For two roles in one test, create a second context from the other state. Permission tests assert the forbidden page or a 403 for the role that must not have access, and that nothing changed.

## Seed and reset
Look for a test-only endpoint (for example `/api/v1/test/reset`, `/test/seed?scenario=...`) or the OpenAPI spec before writing UI setup. Reset in a `beforeAll`/worker fixture, create per-test records through the API.

## Factories
```ts
let n = 0
export const uniq = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${n++}`
export const orderInput = (over = {}) => ({ customer: uniq('cust'), lines: [{ sku: 'MUG-1', qty: 1 }], ...over })
```
Unique values keep parallel workers apart and make cleanup targeted.

## Fixture with teardown
```ts
export const test = base.extend<{ order: { id: string }; ordersPage: OrdersPage }>({
  order: async ({ request }, use) => {
    const res = await request.post('/api/v1/orders', { data: orderInput() })
    const created = await res.json()
    await use(created)
    await request.delete(`/api/v1/orders/${created.id}`)
  },
  ordersPage: async ({ page }, use) => use(new OrdersPage(page)),
})
```
Use `{ scope: 'worker' }` only for read-only shared data.

## Component and flow objects
```ts
export class DataGrid {
  constructor(private root: Locator) {}
  row = (name: string | RegExp) => this.root.getByRole('row', { name })
  async sortBy(column: string) { await this.root.getByRole('columnheader', { name: column }).click() }
}
```
One object per reusable widget (grid, filter builder, dialog, board, date picker) so every spec drives it the same way. Objects expose locators and actions; specs hold the `expect` calls.
