// The ONE unscoped read of the public API (ADR 0043): an API key is looked up by its hash before the
// organization is known. Read only, plus the `lastUsedAt` stamp; every other query of the public path
// is built with `forOrganization(row.organizationId)` afterwards (like widget/unscoped.ts, ADR 0035).
import type { PrismaClient } from '../db.js';

export interface ApiKeyRow {
  id: string;
  organizationId: string;
  keyHash: string;
  lastUsedAt: Date | null;
}

/** An active key of a not deleted organization, or null. */
export function findActiveKeyByHash(db: PrismaClient, keyHash: string): Promise<ApiKeyRow | null> {
  return db.apiKey.findFirst({
    where: { keyHash, revokedAt: null, organization: { deletedAt: null } },
    select: { id: true, organizationId: true, keyHash: true, lastUsedAt: true },
  });
}

/** Stamps the use, at most once per `everyMs`: the condition is part of the statement. */
export async function stampUse(
  db: PrismaClient,
  row: Pick<ApiKeyRow, 'id'>,
  now: Date,
  everyMs: number,
): Promise<void> {
  await db.apiKey.updateMany({
    where: {
      id: row.id,
      revokedAt: null,
      OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - everyMs) } }],
    },
    data: { lastUsedAt: now },
  });
}
