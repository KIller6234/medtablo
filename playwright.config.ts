import { defineConfig } from '@playwright/test';

// `globalSetup` starts a temporary Postgres + API server + admin/player dev servers on free ports
// and removes them afterwards (e2e/support/stack.ts). Nothing from the developer's .env is used.
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  use: { trace: 'retain-on-failure', locale: 'uk-UA' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
