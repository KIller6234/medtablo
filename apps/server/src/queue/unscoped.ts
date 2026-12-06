// UNSCOPED read of the queue settings of EVERY live organization, on purpose (like
// alerts/unscoped.ts): one process-wide scheduler has to know them all. Read-only, one column,
// soft-deleted organizations excluded. Everything per organization elsewhere uses forOrganization().
import type { PrismaClient } from '../db.js';

export interface QueueConfigRow {
  organizationId: string;
  /** `Settings.queue` (including the encrypted key); null without a Settings row. */
  queue: unknown;
}

export async function listQueueConfigs(
  db: PrismaClient,
  only?: string[],
): Promise<QueueConfigRow[]> {
  const rows = await db.organization.findMany({
    where: { deletedAt: null, ...(only ? { id: { in: only } } : {}) },
    select: { id: true, settings: { select: { queue: true } } },
    orderBy: { id: 'asc' },
  });
  return rows.map((r) => ({ organizationId: r.id, queue: r.settings?.queue ?? null }));
}
