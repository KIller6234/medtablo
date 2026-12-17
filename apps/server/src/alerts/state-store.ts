// The Prisma side of the alert state (R2.2, ADR 0039). UNSCOPED on purpose, with the plain client:
// `AlertState` is one row per provider region, shared by every clinic of it, and has no
// organizationId; the tenant client refuses it (tenant-relations.ts: PLATFORM_ONLY_MODELS). Like
// `unscoped.ts`, this is the only place that touches the table. Nothing from here reaches a client.
import type { PrismaClient } from '../db.js';
import type {
  AlertStateStore,
  StartedSource,
  StoredAlertState,
  StoredStatus,
} from './state-keeper.js';

const isStatus = (s: string): s is StoredStatus => s === 'R' || s === 'Y' || s === 'P';
const isSource = (s: string): s is StartedSource => s === 'provider' || s === 'detected';

export function createPrismaAlertStateStore(db: PrismaClient): AlertStateStore {
  return {
    async load(): Promise<StoredAlertState[]> {
      const rows = await db.alertState.findMany({
        select: {
          regionId: true,
          status: true,
          startedAt: true,
          startedSource: true,
          lastConfirmedAt: true,
        },
        orderBy: { regionId: 'asc' },
        take: 1000,
      });
      const out: StoredAlertState[] = [];
      for (const r of rows) {
        // The CHECK constraints make anything else impossible; a row from a future version is skipped.
        if (!isStatus(r.status) || !isSource(r.startedSource)) continue;
        out.push({
          regionId: r.regionId,
          status: r.status,
          startedAt: r.startedAt.getTime(),
          startedSource: r.startedSource,
          lastConfirmedAt: r.lastConfirmedAt.getTime(),
        });
      }
      return out;
    },

    async save(rows: StoredAlertState[]): Promise<void> {
      if (rows.length === 0) return;
      // One transaction: a batch is written whole or not at all.
      await db.$transaction(
        rows.map((r) => {
          const data = {
            status: r.status,
            startedAt: new Date(r.startedAt),
            startedSource: r.startedSource,
            lastConfirmedAt: new Date(r.lastConfirmedAt),
          };
          return db.alertState.upsert({
            where: { regionId: r.regionId },
            create: { regionId: r.regionId, ...data },
            update: data,
          });
        }),
      );
    },

    async remove(regionIds: string[]): Promise<void> {
      if (regionIds.length === 0) return;
      await db.alertState.deleteMany({ where: { regionId: { in: regionIds } } });
    },
  };
}
