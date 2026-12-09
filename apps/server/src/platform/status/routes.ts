// The automatic status schedule of a client's accesses, for the card in the superadmin (ДП-3).
import { validate } from '../../http-errors.js';
import type { PrismaClient } from '../../db.js';
import { AUTO_STATUS_ACTION } from '../../jobs/access-status.js';
import { findClient } from '../clients/context.js';
import { clientParams } from '../clients/schemas.js';
import { platformGuard } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import { DEFAULT_SCHEDULE, nextTransition, type ScheduleOptions } from './transitions.js';

type Step = { status?: unknown };
const statusOf = (v: unknown): string | null =>
  v && typeof v === 'object' && typeof (v as Step).status === 'string'
    ? ((v as Step).status as string)
    : null;

export async function accessSchedule(
  db: PrismaClient,
  clock: () => number,
  organizationId: string,
  schedule: ScheduleOptions = DEFAULT_SCHEDULE,
) {
  await findClient(db, organizationId);
  const rows = await db.entitlement.findMany({
    where: { organizationId },
    orderBy: { createdAt: 'asc' },
    select: { id: true, status: true, endsAt: true },
  });
  const autos = await db.auditLog.findMany({
    where: { organizationId, actorType: 'system', action: AUTO_STATUS_ACTION },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { entityId: true, createdAt: true, before: true, after: true },
  });
  const now = clock();
  return {
    items: rows.map((row) => {
      const auto = autos.find((a) => a.entityId === row.id);
      const next = nextTransition(row, now, schedule);
      return {
        id: row.id,
        next: next ? { to: next.to, at: next.at.toISOString() } : null,
        last: auto
          ? {
              at: auto.createdAt.toISOString(),
              from: statusOf(auto.before),
              to: statusOf(auto.after),
            }
          : null,
      };
    }),
  };
}

export const statusModule: PlatformModule = (scope, { db, clock }) => {
  scope.get(
    '/clients/:id/access-schedule',
    { onRequest: platformGuard('owner', 'manager') },
    async (req) => accessSchedule(db, clock, validate(req).params(clientParams).id),
  );
};
