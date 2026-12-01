import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';

// Dev default = local embedded database (`npm run db:start`); loopback only, not a secret.
const DEV_URL = 'postgresql://medtablo:medtablo@127.0.0.1:54329/medtablo';

function resolveUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url) return url;
  // The dev fallback is only for development/test, never production.
  if (process.env.NODE_ENV === 'production')
    throw new Error('DATABASE_URL is required in production');
  return DEV_URL;
}

export function createPrisma(connectionString = resolveUrl()): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

export type { PrismaClient };

let shared: PrismaClient | undefined;
/** Lazily created process-wide client. Application code must reach it only via repo/. */
export function prisma(): PrismaClient {
  return (shared ??= createPrisma());
}
