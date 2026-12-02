// Single source of truth for the database URL (used by db.ts, config.ts and prisma.config.ts).
// Dev default = local embedded database (`npm run db:start`); loopback only, not a secret.
const DEV_URL = 'postgresql://medtablo:medtablo@127.0.0.1:54329/medtablo';

export function resolveDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.DATABASE_URL;
  if (url) return url;
  // The dev fallback exists only outside production.
  if (env.NODE_ENV === 'production') throw new Error('DATABASE_URL is required in production');
  return DEV_URL;
}
