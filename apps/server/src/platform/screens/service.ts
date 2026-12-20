// Screens of every client (СА-5). `db` is the unscoped client on purpose. The columns are named one
// by one: the pairing code and the token hash never leave the database here.
import { SCREEN_LIMITS, type ClientKind } from '@medtablo/shared';
import type { PrismaClient } from '../../db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../http-errors.js';
import { FLUSH_INTERVAL_MS } from '../../screens/liveness.js';
import { writePlatformAudit } from '../audit.js';
import type { PlatformActor } from '../roles.js';
import type { ScreensQuery } from './schemas.js';

/**
 * `lastSeenAt` is a throttled copy of the liveness kept in memory, so a live screen's value may be
 * one write interval old. A screen is shown offline only after that plus the usual window.
 */
const ONLINE_MS = FLUSH_INTERVAL_MS + SCREEN_LIMITS.onlineWindowMs;

/** LIKE wildcards typed by the operator are plain text. */
const contains = (value: string) => ({
  contains: value.replace(/[\\%_]/g, '\\$&'),
  mode: 'insensitive' as const,
});

export async function listScreens(
  db: PrismaClient,
  now: number,
  q: ScreensQuery,
  deviceOf: (screenId: string) => ClientKind | null = () => null,
) {
  const since = new Date(now - ONLINE_MS);
  const and: Prisma.ScreenWhereInput[] = [{ organization: { deletedAt: null } }];
  if (q.client) and.push({ organizationId: q.client });
  if (q.status === 'online') and.push({ tokenHash: { not: null }, lastSeenAt: { gte: since } });
  if (q.status === 'offline') {
    and.push({
      tokenHash: { not: null },
      OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: since } }],
    });
  }
  if (q.search) {
    const like = contains(q.search);
    and.push({
      OR: [
        { name: like },
        { organization: { name: like } },
        { branch: { name: like } },
        { floor: { name: like } },
      ],
    });
  }
  const where: Prisma.ScreenWhereInput = { AND: and };
  const [total, rows] = await Promise.all([
    db.screen.count({ where }),
    db.screen.findMany({
      where,
      orderBy: [{ organization: { name: 'asc' } }, { name: 'asc' }, { id: 'asc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      select: {
        id: true,
        name: true,
        lastSeenAt: true,
        tokenHash: true, // only to tell paired from unpaired; never sent
        clientKind: true,
        appVersion: true,
        organization: { select: { id: true, name: true } },
        branch: { select: { name: true } },
        floor: { select: { number: true, name: true } },
      },
    }),
  ]);
  return {
    total,
    page: q.page,
    pageSize: q.pageSize,
    items: rows.map(({ organization, branch, floor, lastSeenAt, tokenHash, ...row }) => ({
      id: row.id,
      name: row.name,
      client: organization,
      branch: branch?.name ?? null,
      floor,
      status:
        tokenHash === null
          ? 'unpaired'
          : lastSeenAt === null
            ? 'never'
            : lastSeenAt >= since
              ? 'online'
              : 'offline',
      // The last heartbeat this process saw, else the copy in the database (after a restart).
      device:
        tokenHash === null ? null : (deviceOf(row.id) ?? (row.clientKind as ClientKind | null)),
      appVersion: tokenHash === null ? null : row.appVersion,
      lastSeenAt,
    })),
  };
}

export const clientsWithScreens = (db: PrismaClient) =>
  db.organization.findMany({
    where: { deletedAt: null, screens: { some: {} } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true },
  });

export interface UnpairResult {
  id: string;
  /** Present only when this call cleared the token: the caller forgets it in memory. */
  oldHash: string | null;
  organizationId: string;
  changed: boolean;
}

/**
 * Takes a screen off the wall: the token hash is cleared (the row, its name and place stay). One
 * guarded write, so of parallel calls exactly one changes and journals; a repeat is a quiet
 * success. A screen of a deleted client does not exist for the platform (it is not in the list).
 * The journal row carries names and a yes/no only, never the hash.
 */
export async function unpairScreen(
  db: PrismaClient,
  change: { actor: PlatformActor; ip: string | null; reason: string },
  id: string,
): Promise<UnpairResult> {
  return db.$transaction(async (tx) => {
    const screen = await tx.screen.findFirst({
      where: { id, organization: { deletedAt: null } },
      select: {
        name: true,
        tokenHash: true,
        organizationId: true,
        organization: { select: { name: true } },
      },
    });
    if (!screen) throw new AppError(404, 'not_found', 'Екран не знайдено');
    // The hash is read by the same statement that clears it (the row is locked first), so a
    // token written between the lookup above and this write cannot stay in memory.
    const cleared = await tx.$queryRaw<{ oldHash: string }[]>`
      UPDATE "Screen" AS s SET "tokenHash" = NULL
      FROM (SELECT "tokenHash" FROM "Screen" WHERE id = ${id} FOR UPDATE) AS o
      WHERE s.id = ${id} AND s."tokenHash" IS NOT NULL
      RETURNING o."tokenHash" AS "oldHash"`;
    if (cleared.length === 0) {
      return { id, oldHash: null, organizationId: screen.organizationId, changed: false };
    }
    await writePlatformAudit(tx, {
      ...change,
      action: 'screen.unpair',
      entity: 'screen',
      entityId: id,
      organizationId: screen.organizationId,
      before: { paired: true, screen: screen.name, client: screen.organization.name },
      after: { paired: false },
    });
    return {
      id,
      oldHash: cleared[0]!.oldHash,
      organizationId: screen.organizationId,
      changed: true,
    };
  });
}
