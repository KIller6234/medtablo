import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Same alias as apps/admin/vite.config.ts; the Excel libraries are inlined so it applies to them.
  resolve: {
    alias: [
      {
        find: /^fflate$/,
        replacement: fileURLToPath(
          new URL('./apps/admin/src/features/schedule/excel/fflate-sync.ts', import.meta.url),
        ),
      },
    ],
  },
  test: {
    server: { deps: { inline: ['read-excel-file', 'write-excel-file'] } },
    include: ['{apps,packages}/*/src/**/*.test.{ts,tsx}', 'tests/**/*.test.ts'],
    globalSetup: ['./tests/global-setup.ts'],
    environment: 'node',
    setupFiles: ['./apps/admin/src/test/setup.ts'],
    // Test files share one database (counts in db.test.ts are global): run them one at a time.
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
