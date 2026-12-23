// The `sport` block of the player state (ADR 0052). Built for a screen with `template = sport` only; the board
// computes "now" from the sessions itself, so the body only depends on the data (and on the day window of the
// changes and the holidays, which the 10 minute cache lifetime keeps fresh).
import {
  addDays,
  kyivMoment,
  SPORT_LIMITS,
  SPORT_PRODUCT,
  sportWeekCode,
  type PlayerSport,
  type WeekKind,
} from '@medtablo/shared';
import { resolveSectorPlacement } from '../sectors/placement.js';
import { trOf, type Tr } from '../sectors/translations.js';
import type { PrismaClient } from '../db.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';

export interface SportScope {
  organizationId: string;
  branchId: string | null;
  sportVenueId: string | null;
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const midnight = (date: string) => new Date(`${date}T00:00:00Z`);

export async function buildSportBlock(
  db: PrismaClient,
  scope: SportScope,
  langs: readonly string[],
  nowMs: number,
): Promise<PlayerSport | undefined> {
  const scoped = forOrganization(db, scope.organizationId, NOOP_HOOKS);
  // Placement (ADR 0030, 0052): a venue screen follows the branch of its venue, any other screen its own branch.
  const placed = await resolveSectorPlacement(
    scoped,
    SPORT_PRODUCT,
    nowMs,
    scope.branchId,
    scope.sportVenueId
      ? () =>
          scoped.sportVenue.findFirst({
            where: { id: scope.sportVenueId! },
            select: { id: true, branchId: true },
          })
      : null,
  );
  if (!placed) return undefined;
  const { inBranch, own } = placed;
  const today = kyivMoment(nowMs).date;
  const from = midnight(addDays(today, -SPORT_LIMITS.changesBackDays));
  const to = midnight(addDays(today, SPORT_LIMITS.changesAheadDays));
  const venueId = scope.sportVenueId;
  const missing = venueId !== null && own === null;

  const [venues, settings, holidays] = await Promise.all([
    scoped.sportVenue.findMany({
      where: inBranch,
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      take: SPORT_LIMITS.venues,
      select: { id: true, name: true, capacity: true, translations: true },
    }),
    scoped.sportSettings.findFirst({ select: { swapParity: true } }),
    scoped.sportHoliday.findMany({
      where: { ...inBranch, dateTo: { gte: from } },
      orderBy: { dateFrom: 'asc' },
      take: SPORT_LIMITS.holidays,
      select: { dateFrom: true, dateTo: true, title: true, translations: true },
    }),
  ]);
  const venueIndex = new Map(venues.map((v, i) => [v.id, i]));
  const CHANGE_SELECT = {
    sessionId: true,
    date: true,
    cancelled: true,
    venueId: true,
    coach: true,
    startTime: true,
    endTime: true,
    note: true,
    translations: true,
  } as const;
  const SESSION_SELECT = {
    id: true,
    sectionId: true,
    venueId: true,
    weekday: true,
    startTime: true,
    endTime: true,
    coach: true,
    week: true,
    note: true,
    translations: true,
  } as const;
  const findChanges = (extra: object) =>
    scoped.sportChange.findMany({
      where: { date: { gte: from, lte: to }, ...extra },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: SPORT_LIMITS.changes,
      select: CHANGE_SELECT,
    });
  const findSessions = (where: object) =>
    scoped.sportSession.findMany({
      where,
      orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
      take: SPORT_LIMITS.sessions,
      select: SESSION_SELECT,
    });
  let changes: Awaited<ReturnType<typeof findChanges>> = [];
  let sessions: Awaited<ReturnType<typeof findSessions>> = [];
  if (!missing && venueId === null) {
    // All venues: the two reads do not depend on each other.
    [changes, sessions] = await Promise.all([findChanges(inBranch), findSessions(inBranch)]);
  } else if (!missing) {
    // A venue screen needs the sessions of its venue and those a change moves into it (or out of it).
    changes = await findChanges({ OR: [{ venueId }, { session: { venueId } }] });
    sessions = await findSessions({
      OR: [{ venueId }, { id: { in: [...new Set(changes.map((c) => c.sessionId))] } }],
    });
  }
  const sectionIds = [...new Set(sessions.map((s) => s.sectionId))];
  const sections = sectionIds.length
    ? await scoped.sportSection.findMany({
        where: { id: { in: sectionIds } },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        take: SPORT_LIMITS.sections,
        select: {
          id: true,
          name: true,
          ageMin: true,
          ageMax: true,
          level: true,
          translations: true,
        },
      })
    : [];
  const sectionIndex = new Map(sections.map((s, i) => [s.id, i]));

  const withTr = <T extends object>(o: T, tr: Tr | undefined) => (tr ? { ...o, tr } : o);
  const nonEmpty = (k: string, v: string) => (v === '' ? {} : { [k]: v });
  const kept = sessions.filter((s) => venueIndex.has(s.venueId) && sectionIndex.has(s.sectionId));
  // Indexes must be stable after the filter: rebuild them over the kept sessions.
  const keptIndex = new Map(kept.map((s, i) => [s.id, i]));
  return {
    own: venueId && own ? (venueIndex.get(own.id) ?? null) : null,
    venues: venues.map((v) =>
      withTr(
        { name: v.name, ...(v.capacity !== null ? { cap: v.capacity } : {}) },
        trOf(v.translations, langs, ['name']),
      ),
    ),
    sections: sections.map((s) =>
      withTr(
        {
          name: s.name,
          ...(s.ageMin !== null ? { a: s.ageMin } : {}),
          ...(s.ageMax !== null ? { b: s.ageMax } : {}),
          ...nonEmpty('l', s.level),
        },
        trOf(s.translations, langs, ['name', 'level']),
      ),
    ),
    sessions: kept.map((s) =>
      withTr(
        {
          k: sectionIndex.get(s.sectionId)!,
          v: venueIndex.get(s.venueId)!,
          d: s.weekday,
          f: s.startTime,
          e: s.endTime,
          ...nonEmpty('c', s.coach),
          ...(s.week === 'all' ? {} : { w: sportWeekCode(s.week as WeekKind) }),
          ...nonEmpty('o', s.note),
        },
        trOf(s.translations, langs, ['coach', 'note']),
      ),
    ),
    changes: changes
      .filter((c) => keptIndex.has(c.sessionId))
      .map((c) =>
        withTr(
          {
            i: keptIndex.get(c.sessionId)!,
            date: day(c.date),
            ...(c.cancelled ? { x: true as const } : {}),
            ...(c.venueId !== null && venueIndex.has(c.venueId)
              ? { v: venueIndex.get(c.venueId)! }
              : {}),
            ...nonEmpty('c', c.coach),
            ...nonEmpty('f', c.startTime),
            ...nonEmpty('e', c.endTime),
            ...nonEmpty('o', c.note),
          },
          trOf(c.translations, langs, ['coach', 'note']),
        ),
      ),
    holidays: holidays.map((h) =>
      withTr(
        { from: day(h.dateFrom), to: day(h.dateTo), title: h.title },
        trOf(h.translations, langs, ['title']),
      ),
    ),
    ...(settings?.swapParity ? { swap: true as const } : {}),
  };
}
