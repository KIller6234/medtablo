import { PrismaPg } from '@prisma/adapter-pg';
import { resolveDatabaseUrl } from './database-url.js';
import { PrismaClient } from './generated/prisma/client.js';

export function createPrisma(connectionString = resolveDatabaseUrl()): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

export type { PrismaClient };

let shared: PrismaClient | undefined;
/** Lazily created process-wide client. Application code must reach it only via repo/. */
export function prisma(): PrismaClient {
  return (shared ??= createPrisma());
}

/** Disconnects the shared client if it was ever created (shutdown). */
export async function disconnectPrisma(): Promise<void> {
  const client = shared;
  shared = undefined;
  await client?.$disconnect();
}
