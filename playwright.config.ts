import { defineConfig } from '@playwright/test';

const PROD = [/\.prod\.spec\.ts$/, /player-sw\.spec\.ts$/];
const CSP = /csp-zones\.spec\.ts$/;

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
  // `chromium`: the board and the admin on Vite dev servers. `player-prod`: the PRODUCTION build of the
  // player (the service worker registers only there) behind a small proxy; see e2e/support/prod-board.ts.
  // Run one project: `npx playwright test --project=player-prod` (LD_LIBRARY_PATH as for Chromium).
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' }, testIgnore: [...PROD, CSP] },
    { name: 'player-prod', use: { browserName: 'chromium' }, testMatch: PROD },
    // `csp-zones`: production builds of both SPAs behind one origin with the zone CSP (e2e/support/csp-proxy.ts).
    { name: 'csp-zones', use: { browserName: 'chromium' }, testMatch: CSP },
  ],
});
