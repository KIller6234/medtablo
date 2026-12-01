import { defineConfig } from 'prisma/config';

// Dev default = the local embedded database from `npm run db:start` (loopback only, not a secret).
const DEV_URL = 'postgresql://medtablo:medtablo@127.0.0.1:54329/medtablo';

function resolveUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url) return url;
  if (process.env.NODE_ENV === 'production')
    throw new Error('DATABASE_URL is required in production');
  return DEV_URL;
}

export default defineConfig({
  schema: 'apps/server/prisma/schema.prisma',
  migrations: {
    path: 'apps/server/prisma/migrations',
    seed: 'tsx apps/server/src/seed-cli.ts',
  },
  datasource: { url: resolveUrl() },
});
