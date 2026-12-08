// Test-only cleanup. AuditLog rows with actorType = platform cannot be updated or deleted (database
// triggers, ADR 0017), so a test that wrote some must switch the triggers off to remove them and
// then its organization. Needs the table owner; never use this in application code.
import type { PrismaClient } from '../../apps/server/src/db.js';

/** Removes every journal row of the organizations, and platform rows without a client by actor. */
export async function purgeAuditLog(
  db: PrismaClient,
  organizationIds: string[],
  actors: string[] = [],
): Promise<void> {
  await db.$transaction([
    db.$executeRawUnsafe('ALTER TABLE "AuditLog" DISABLE TRIGGER USER'),
    db.auditLog.deleteMany({
      where: {
        OR: [
          { organizationId: { in: organizationIds } },
          { organizationId: null, actor: { in: actors } },
        ],
      },
    }),
    db.$executeRawUnsafe('ALTER TABLE "AuditLog" ENABLE TRIGGER USER'),
  ]);
}
