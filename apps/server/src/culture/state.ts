// The `culture` block of the player state (ADR 0053). Built for a screen with `template = culture` only; the
// board computes "now" from the shows itself, so the body only depends on the data and on the window of dates
// around the server day (the 10 minute cache lifetime keeps the window fresh).
import {
  addDays,
  CULTURE_LIMITS,
  CULTURE_PRODUCT,
  cultureStatusCode,
  kyivMoment,
  type PlayerCulture,
  type ShowStatus,
} from '@medtablo/shared';
import { resolveSectorPlacement } from '../sectors/placement.js';
import { trOf, type Tr } from '../sectors/translations.js';
import type { PrismaClient } from '../db.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';

export interface CultureScope {
  organizationId: string;
  branchId: string | null;
  cultureVenueId: string | null;
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const midnight = (date: string) => new Date(`${date}T00:00:00Z`);

export async function buildCultureBlock(
  db: PrismaClient,
  scope: CultureScope,
  langs: readonly string[],
  nowMs: number,
): Promise<PlayerCulture | undefined> {
  const scoped = forOrganization(db, scope.organizationId, NOOP_HOOKS);
  // Placement (ADR 0030, 0053): a hall screen follows the branch of its hall, any other screen its own branch.
  const placed = await resolveSectorPlacement(
    scoped,
    CULTURE_PRODUCT,
    nowMs,
    scope.branchId,
    scope.cultureVenueId
      ? () =>
          scoped.cultureVenue.findFirst({
            where: { id: scope.cultureVenueId! },
            select: { id: true, branchId: true },
          })
      : null,
  );
  if (!placed) return undefined;
  const { inBranch, own } = placed;
  const today = kyivMoment(nowMs).date;
  // The settings first: the window of dates is the horizon of the venue plus a day on each side (ADR 0053).
  const settings = await scoped.cultureSettings.findFirst({ select: { horizonDays: true } });
  const hz = settings?.horizonDays ?? CULTURE_LIMITS.horizonDefault;
  const from = midnight(addDays(today, -CULTURE_LIMITS.showsBackDays));
  const to = midnight(addDays(today, hz + 1));
  const venueId = scope.cultureVenueId;
  // A hall screen whose hall is gone (or of a branch outside the tariff) shows no shows at all.
  const missing = venueId !== null && own === null;

  const [venues, holidays, shows] = await Promise.all([
    scoped.cultureVenue.findMany({
      where: inBranch,
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      take: CULTURE_LIMITS.venues,
      select: { id: true, name: true, capacity: true, translations: true },
    }),
    scoped.cultureHoliday.findMany({
      where: { ...inBranch, dateTo: { gte: from } },
      orderBy: { dateFrom: 'asc' },
      take: CULTURE_LIMITS.holidays,
      select: { dateFrom: true, dateTo: true, title: true, translations: true },
    }),
    missing
      ? Promise.resolve([])
      : scoped.cultureShow.findMany({
          where: {
            ...inBranch,
            date: { gte: from, lte: to },
            ...(venueId !== null ? { venueId } : {}),
          },
          orderBy: [{ date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
          take: CULTURE_LIMITS.boardShows,
          select: {
            eventId: true,
            venueId: true,
            date: true,
            startTime: true,
            endTime: true,
            price: true,
            status: true,
            note: true,
            translations: true,
          },
        }),
  ]);
  const venueIndex = new Map(venues.map((v, i) => [v.id, i]));
  const kept = shows.filter((s) => venueIndex.has(s.venueId));
  const eventIds = [...new Set(kept.map((s) => s.eventId))];
  const events = eventIds.length
    ? await scoped.cultureEvent.findMany({
        where: { id: { in: eventIds } },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        take: CULTURE_LIMITS.events,
        select: {
          id: true,
          title: true,
          kind: true,
          ageLimit: true,
          durationMin: true,
          description: true,
          translations: true,
        },
      })
    : [];
  const eventIndex = new Map(events.map((e, i) => [e.id, i]));

  const withTr = <T extends object>(o: T, tr: Tr | undefined) => (tr ? { ...o, tr } : o);
  const nonEmpty = (k: string, v: string) => (v === '' ? {} : { [k]: v });
  return {
    own: venueId && own ? (venueIndex.get(own.id) ?? null) : null,
    hz,
    // The poster is cut at the limit of the board: the board says so instead of showing a silently short list.
    ...(shows.length >= CULTURE_LIMITS.boardShows ? { cut: true as const } : {}),
    venues: venues.map((v) =>
      withTr(
        { name: v.name, ...(v.capacity !== null ? { cap: v.capacity } : {}) },
        trOf(v.translations, langs, ['name']),
      ),
    ),
    events: events.map((e) =>
      withTr(
        {
          t: e.title,
          ...nonEmpty('k', e.kind),
          ...nonEmpty('a', e.ageLimit),
          ...(e.durationMin !== null ? { m: e.durationMin } : {}),
          ...nonEmpty('d', e.description),
        },
        trOf(e.translations, langs, ['title', 'kind', 'description']),
      ),
    ),
    shows: kept
      .filter((s) => eventIndex.has(s.eventId))
      .map((s) => {
        const code = cultureStatusCode(s.status as ShowStatus);
        return withTr(
          {
            n: eventIndex.get(s.eventId)!,
            v: venueIndex.get(s.venueId)!,
            d: day(s.date),
            f: s.startTime,
            e: s.endTime,
            ...nonEmpty('p', s.price),
            ...(code > 0 ? { s: code } : {}),
            ...nonEmpty('o', s.note),
          },
          trOf(s.translations, langs, ['price', 'note']),
        );
      }),
    holidays: holidays.map((h) =>
      withTr(
        { from: day(h.dateFrom), to: day(h.dateTo), title: h.title },
        trOf(h.translations, langs, ['title']),
      ),
    ),
  };
}
