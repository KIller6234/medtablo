import { defineConfig } from 'prisma/config';
import { resolveDatabaseUrl } from './apps/server/src/database-url.js';

export default defineConfig({
  schema: 'apps/server/prisma/schema.prisma',
  migrations: {
    path: 'apps/server/prisma/migrations',
    seed: 'tsx apps/server/src/seed-cli.ts',
  },
  datasource: { url: resolveDatabaseUrl() },
});
