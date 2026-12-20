// The ONE unscoped read of the website widget (ADR 0040 section 9): a public key is looked up before
// the organization is known. Read only; every other query of the public path is built with
// `forOrganization(row.organizationId)` afterwards (like auth/unscoped.ts, ADR 0035).
import type { PrismaClient } from '../db.js';

export interface PublicKeyRow {
  id: string;
  organizationId: string;
  publicKey: string;
  branchId: string | null;
  allowedOrigins: string[];
  lastSeenAt: Date | null;
}

/** An active key of a not deleted organization, or null. */
export function findActiveKey(db: PrismaClient, publicKey: string): Promise<PublicKeyRow | null> {
  return db.widgetKey.findFirst({
    where: { publicKey, revokedAt: null, organization: { deletedAt: null } },
    select: {
      id: true,
      organizationId: true,
      publicKey: true,
      branchId: true,
      allowedOrigins: true,
      lastSeenAt: true,
    },
  });
}
