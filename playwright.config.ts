import { defineConfig } from '@playwright/test'
import { E2E_DATA_FILE, E2E_REPOSITORIES } from './e2e/fixture'

// Separate from the dev ports (8787/5173) so e2e can run while a dev Tower is up.
const API_PORT = 8797
const UI_PORT = 5179
export const E2E_TOKEN = 'ct_e2e_admin_token'

export default defineConfig({
  testDir: './e2e',
  // Tests share one Tower instance and one governed repo, so they run in order.
  workers: 1,
  fullyParallel: false,
  // Publishing shells out to `opencode debug agent` once per agent.
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://127.0.0.1:${UI_PORT}`,
    trace: 'retain-on-failure',
    // Signed in as the e2e admin without going through the sign-in screen.
    storageState: {
      cookies: [],
      origins: [
        {
          origin: `http://127.0.0.1:${UI_PORT}`,
          localStorage: [{ name: 'ct.token', value: E2E_TOKEN }],
        },
      ],
    },
  },
  webServer: [
    {
      command: 'pnpm exec tsx e2e/fixture.ts && pnpm exec tsx server/index.ts',
      port: API_PORT,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        PORT: String(API_PORT),
        CT_DATA_FILE: E2E_DATA_FILE,
        CT_REPOSITORY_ROOTS: E2E_REPOSITORIES,
        CT_API_TOKEN: E2E_TOKEN,
        CT_ALLOWED_ORIGINS: `http://127.0.0.1:${UI_PORT}`,
      },
    },
    {
      command: `pnpm exec vite --host 127.0.0.1 --port ${UI_PORT} --strictPort`,
      port: UI_PORT,
      reuseExistingServer: false,
      env: { VITE_API_URL: `http://127.0.0.1:${API_PORT}` },
    },
  ],
})
