# Scaffold a Playwright suite

Use only when the repository has no Playwright setup, and only through paths the policy lets you write. List what the policy blocks instead of working around it. Installing the package and browsers is a separate approved step (setup), never part of a test file.

## Layout
```
playwright.config.ts
tests/
  setup/auth.setup.ts        # one storageState per role
  fixtures/index.ts          # test.extend: roles, seeded data, objects
  pages/                     # component and flow objects, no assertions
  helpers/                   # data factories, api client
  specs/<feature>/*.spec.ts  # one behaviour per test
playwright/.auth/            # generated state, git-ignored
```

## Config
```ts
import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: ['**/*.spec.ts', '**/*.setup.ts'],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0, // report a pass on retry as flaky
  reporter: [['list'], ['html', { open: 'never' }], ['json', { outputFile: 'test-results/results.json' }]],
  expect: { timeout: 5_000 },
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:5173',
    testIdAttribute: 'data-testid', // match what the app really uses
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 10_000,
  },
  projects: [
    { name: 'setup', testMatch: /.*\.setup\.ts/ },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
      testIgnore: /.*\.setup\.ts/,
    },
  ],
  // Start the app only when the project documents a command; otherwise the person starts it.
  // webServer: { command: 'npm run dev', url: 'http://localhost:5173', reuseExistingServer: true },
})
```
Add a mobile or Firefox project only when the plan asks for it. Add `tests/**` outputs (`test-results/`, `playwright-report/`, `playwright/.auth/`) to `.gitignore` if the policy allows.

## Scripts and tags
`"test:e2e": "playwright test"`. Tag with `{ tag: '@smoke' }` and run `npx playwright test --grep @smoke`.

## Evidence
Attach what a reviewer needs: `await testInfo.attach('order-payload', { body: JSON.stringify(payload), contentType: 'application/json' })`.
