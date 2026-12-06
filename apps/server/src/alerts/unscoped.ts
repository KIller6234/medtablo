// UNSCOPED read of the alert settings of EVERY live organization, with the plain client, on
// purpose: one upstream request serves all organizations of a region, so the poller must know them
// all (like the auth lookups before the organization is known, see auth/unscoped.ts). Read-only,
// only the columns it needs, soft-deleted organizations excluded. Every per-organization read or
// write elsewhere in this module goes through forOrganization().
import type { PrismaClient } from '../db.js';

export interface AlertConfigRow {
  organizationId: string;
  /** `Settings.alerts`; null when the organization has no Settings row yet. */
  alerts: unknown;
}

export async function listAlertConfigs(
  db: PrismaClient,
  only?: string[],
): Promise<AlertConfigRow[]> {
  const rows = await db.organization.findMany({
    where: { deletedAt: null, ...(only ? { id: { in: only } } : {}) },
    select: { id: true, settings: { select: { alerts: true } } },
    orderBy: { id: 'asc' },
  });
  return rows.map((r) => ({ organizationId: r.id, alerts: r.settings?.alerts ?? null }));
}
