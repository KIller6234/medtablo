import { PrismaPg } from '@prisma/adapter-pg';
import { dbPoolMaxFromEnv } from './config.js';
import { resolveDatabaseUrl } from './database-url.js';
import { PrismaClient } from './generated/prisma/client.js';

export interface PrismaTuning {
  /** Max pooled connections (pg default 10). */
  poolMax?: number;
  /** Prisma `maxWait` (ms) for starting an interactive transaction (default 2000). */
  maxWaitMs?: number;
}

export function createPrisma(
  connectionString = resolveDatabaseUrl(),
  tuning: PrismaTuning = {},
): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString, ...(tuning.poolMax ? { max: tuning.poolMax } : {}) }),
    ...(tuning.maxWaitMs ? { transactionOptions: { maxWait: tuning.maxWaitMs } } : {}),
  });
}

export type { PrismaClient };

let shared: PrismaClient | undefined;
/** Lazily created process-wide client. Application code must reach it only via repo/. */
export function prisma(): PrismaClient {
  return (shared ??= createPrisma(undefined, { poolMax: dbPoolMaxFromEnv() }));
}

/** Disconnects the shared client if it was ever created (shutdown). */
export async function disconnectPrisma(): Promise<void> {
  const client = shared;
  shared = undefined;
  await client?.$disconnect();
}
