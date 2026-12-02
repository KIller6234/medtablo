import { toLook, type PlayerState } from '@medtablo/shared';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import { forOrganization } from '../tenant.js';
import type { ScreenIdentity } from './guards.js';

const asHours = (v: unknown): string[] => {
  const a = Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : '')) : [];
  return Array.from({ length: 5 }, (_, i) => a[i] ?? '');
};

/**
 * The schedule a screen may show (ADR 0005 section 2: explicit allow-list). The floor comes from
 * the screen row read by `requireScreen` on this very request, so an admin change applies at once.
 * A screen bound to a floor never receives doctors of other floors.
 */
export async function buildPlayerState(
  db: PrismaClient,
  screen: ScreenIdentity,
  now: number,
): Promise<PlayerState> {
  const scoped = forOrganization(db, screen.organizationId);
  const [org, floor, rows] = await Promise.all([
    scoped.organization.findFirst({
      select: { name: true, subtitle: true, logoUrl: true, theme: true, largeText: true },
    }),
    screen.floorId
      ? scoped.floor.findFirst({
          where: { id: screen.floorId },
          select: { number: true, name: true },
        })
      : null,
    scoped.doctor.findMany({
      where: screen.floorId ? { floorId: screen.floorId } : {},
      orderBy: [{ floor: { number: 'asc' } }, { sortOrder: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        spec: true,
        name: true,
        cabinet: true,
        hours: true,
        note: true,
        isOff: true,
        floor: { select: { number: true } },
      },
    }),
  ]);
  if (!org)
    throw new AppError(401, 'invalid_screen_token', 'Екран не підключено або токен відкликано');
  if (screen.floorId && !floor) {
    throw new AppError(409, 'screen_floor_missing', 'Поверх екрана не знайдено');
  }
  return {
    serverTime: new Date(now).toISOString(),
    organization: { name: org.name, subtitle: org.subtitle, logoUrl: org.logoUrl },
    look: toLook(org),
    floor: floor ? { number: floor.number, name: floor.name } : null,
    doctors: rows.map((d) => ({
      id: d.id,
      floorNumber: d.floor?.number ?? null,
      spec: d.spec,
      name: d.name,
      cabinet: d.cabinet,
      hours: asHours(d.hours),
      note: d.note,
      isOff: d.isOff,
    })),
  };
}
