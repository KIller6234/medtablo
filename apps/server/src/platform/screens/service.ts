// Screens of every client (СА-5). `db` is the unscoped client on purpose. The columns are named one
// by one: the pairing code and the token hash never leave the database here.
import { SCREEN_LIMITS } from '@medtablo/shared';
import type { PrismaClient } from '../../db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { FLUSH_INTERVAL_MS } from '../../screens/liveness.js';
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

export async function listScreens(db: PrismaClient, now: number, q: ScreensQuery) {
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
    items: rows.map(({ organization, branch, floor, lastSeenAt, tokenHash, id, name }) => ({
      id,
      name,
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
