import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{apps,packages}/*/src/**/*.test.{ts,tsx}', 'tests/**/*.test.ts'],
    globalSetup: ['./tests/global-setup.ts'],
    environment: 'node',
    setupFiles: ['./apps/admin/src/test/setup.ts'],
    // Test files share one database (counts in db.test.ts are global): run them one at a time.
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
