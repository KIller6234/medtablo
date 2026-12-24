// The import of the shows (ADR 0053, ADR 0004): the browser sends the parsed matrix; the server checks every
// row against the show schema of the core, maps the event and hall names and writes everything in ONE
// serializable transaction or nothing (a bad row is reported by number and nothing is written).
import {
  CULTURE_LIMITS,
  CULTURE_PRODUCT,
  endFromDuration,
  parseShowMatrix,
  type CultureIssue,
  type ShowImportRow,
  type ShowStatus,
} from '@medtablo/shared';
import type { tenantDb } from '../auth/index.js';
import type { Prisma } from '../generated/prisma/client.js';
import { customFieldsOf } from '../sectors/custom-fields.js';
import { AppError } from '../http-errors.js';
import { inBranch, type ActiveBranch } from '../switcher/active-branch.js';

type Db = Pick<
  ReturnType<typeof tenantDb>,
  'cultureEvent' | 'cultureVenue' | 'cultureShow' | 'customField'
>;
export type CultureImportMode = 'replace' | 'add';

export interface CultureImportReport {
  ok: boolean;
  rows: number;
  /** Shows the file leaves in the poster: new ones plus kept ones. */
  shows: number;
  newEvents: string[];
  newVenues: string[];
  events: number;
  venues: number;
  updatedEvents: number;
  /** Shows of the poster the file changes (end, or a price, note or own field it fills), and those among them that carry a status or a note. */
  updatedShows: number;
  updatedMarked: number;
  /** What a replace removes: the events and the range of dates, for the confirmation of the cabinet. */
  removedFrom: string | null;
  removedTo: string | null;
  removedEvents: string[];
  /** Shows deleted by a replace (a show that stays, with its status, is not counted). */
  removed: number;
  /** Of the deleted shows, those that carry a status or a comment set in the cabinet: the cabinet asks before they are lost. */
  removedMarked: number;
  /** Rows repeated in the file or, with `add`, already in the poster (skipped). */
  duplicates: number;
  errors: CultureIssue[];
  truncated: boolean;
}

/** Two rows that agree on everything are one show (a row typed twice). */
const rowKey = (r: ShowImportRow) =>
  [
    r.event.toLowerCase(),
    r.venue.toLowerCase(),
    r.date,
    r.startTime,
    r.endTime,
    r.price,
    r.status ?? '',
    r.note,
    JSON.stringify(r.extra),
  ].join('\u0000');

interface EventFacts {
  title: string;
  kind: string;
  age: string;
  duration: number | null;
  firstRow: number;
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const slotOf = (eventId: string, venueId: string, date: string, start: string) =>
  [eventId, venueId, date, start].join('\u0000');

/** Plans (and with `write` performs) an import inside the caller's transaction. */
export async function runCultureImport(
  tx: Db,
  matrix: readonly (readonly unknown[])[],
  mode: CultureImportMode,
  active: ActiveBranch,
  write: boolean,
  opts: { nowMs?: number; expectedRemoved?: number | undefined } = {},
): Promise<CultureImportReport> {
  const custom = await customFieldsOf(tx, CULTURE_PRODUCT);
  const parsed = parseShowMatrix(custom, matrix);
  const report: CultureImportReport = {
    ok: false,
    rows: parsed.rowCount,
    shows: 0,
    newEvents: [],
    newVenues: [],
    events: 0,
    venues: 0,
    updatedEvents: 0,
    updatedShows: 0,
    updatedMarked: 0,
    removed: 0,
    removedFrom: null,
    removedTo: null,
    removedEvents: [],
    removedMarked: 0,
    duplicates: 0,
    errors: [...parsed.errors],
    truncated: parsed.truncated,
  };
  if (report.errors.length > 0) return report;
  if (parsed.shows.length === 0) {
    report.errors.push({ row: 0, key: null, code: 'empty_file' });
    return report;
  }
  // A date long gone is a typo in the year, not a poster: the file is refused whole.
  const oldest = new Date((opts.nowMs ?? Date.now()) - CULTURE_LIMITS.importPastDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
  for (const r of parsed.shows) {
    if (r.date < oldest && report.errors.length < 100) {
      report.errors.push({ row: r.row, key: 'date', code: 'date_too_old' });
    }
  }
  if (report.errors.length > 0) return report;

  // Names are unique in the whole organization (case-insensitive), so all of them are looked at.
  const [eventRows, venueRows] = await Promise.all([
    tx.cultureEvent.findMany({
      select: {
        id: true,
        title: true,
        branchId: true,
        kind: true,
        ageLimit: true,
        durationMin: true,
      },
      take: CULTURE_LIMITS.events + 1,
    }),
    tx.cultureVenue.findMany({
      select: { id: true, name: true, branchId: true },
      take: CULTURE_LIMITS.venues + 1,
    }),
  ]);
  const eventBy = new Map(eventRows.map((e) => [e.title.toLowerCase(), e]));
  const venueBy = new Map(venueRows.map((v) => [v.name.toLowerCase(), v]));
  const events = new Map<string, EventFacts>();
  const venues = new Map<string, string>();
  const bad = (row: number, k: string, code: string) => {
    if (report.errors.length < 100) report.errors.push({ row, key: k, code });
  };
  for (const r of parsed.shows) {
    const ek = r.event.toLowerCase();
    const vk = r.venue.toLowerCase();
    const e = eventBy.get(ek);
    if (e && !inBranch(active, e.branchId)) bad(r.row, 'event', 'event_other_branch');
    const v = venueBy.get(vk);
    if (v && !inBranch(active, v.branchId)) bad(r.row, 'venue', 'venue_other_branch');
    if (!venues.has(vk)) venues.set(vk, r.venue);
    const f = events.get(ek);
    if (f) {
      f.kind ||= r.kind;
      f.age ||= r.age;
      f.duration ??= r.durationMin;
    } else {
      events.set(ek, {
        title: r.event,
        kind: r.kind,
        age: r.age,
        duration: r.durationMin,
        firstRow: r.row,
      });
    }
  }
  // An empty end is the start plus the duration: the file's own, or else the stored one of the event.
  for (const r of parsed.shows) {
    if (r.endTime !== '') continue;
    const duration =
      events.get(r.event.toLowerCase())?.duration ??
      eventBy.get(r.event.toLowerCase())?.durationMin;
    const end = endFromDuration(r.startTime, duration);
    if (end === null) bad(r.row, 'end', 'end_required');
    else r.endTime = end;
  }
  if (report.errors.length > 0) {
    report.errors.sort((a, b) => a.row - b.row);
    return report;
  }
  const newEvents = [...events].filter(([k]) => !eventBy.has(k));
  const newVenues = [...venues].filter(([k]) => !venueBy.has(k));
  if (eventRows.length + newEvents.length > CULTURE_LIMITS.events) {
    throw new AppError(409, 'event_limit', 'Забагато подій: перевищено ліміт закладу');
  }
  if (venueRows.length + newVenues.length > CULTURE_LIMITS.venues) {
    throw new AppError(409, 'venue_limit', 'Забагато залів: перевищено ліміт закладу');
  }

  const seen = new Set<string>();
  const slotsSeen = new Set<string>();
  const uniqueAll: ShowImportRow[] = [];
  for (const r of parsed.shows) {
    const k = rowKey(r);
    if (seen.has(k)) report.duplicates++;
    else {
      seen.add(k);
      // The same slot with different data is a mistake of the file, never a silent "last row wins".
      const sk = [r.event.toLowerCase(), r.venue.toLowerCase(), r.date, r.startTime].join('\u0000');
      if (slotsSeen.has(sk)) bad(r.row, 'start', 'duplicate_slot');
      slotsSeen.add(sk);
      uniqueAll.push(r);
    }
  }
  if (report.errors.length > 0) {
    report.errors.sort((a, b) => a.row - b.row);
    return report;
  }
  // An add never rewrites a stored event: only a replace carries the kind, age and duration of the file.
  const changed = [...events].filter(([k, f]) => {
    const e = eventBy.get(k);
    return (
      mode === 'replace' &&
      e &&
      ((f.kind !== '' && f.kind !== e.kind) ||
        (f.age !== '' && f.age !== e.ageLimit) ||
        (f.duration !== null && f.duration !== e.durationMin))
    );
  });
  report.newEvents = newEvents.map(([, f]) => f.title);
  report.newVenues = newVenues.map(([, name]) => name);
  report.events = events.size;
  report.venues = venues.size;
  report.updatedEvents = changed.length;

  const eventIds = [...events.keys()]
    .map((k) => eventBy.get(k)?.id)
    .filter((id): id is string => id !== undefined);
  // A replace works per event: from the earliest date the file gives for THAT event, and only in the halls the
  // file names for it. What was shown before, or in another hall, is history or another poster and stays.
  const windowOf = new Map<string, { from: string; venues: Set<string> }>();
  for (const r of uniqueAll) {
    const eid = eventBy.get(r.event.toLowerCase())?.id;
    const vid = venueBy.get(r.venue.toLowerCase())?.id;
    if (!eid) continue;
    const w = windowOf.get(eid) ?? { from: r.date, venues: new Set<string>() };
    if (r.date < w.from) w.from = r.date;
    if (vid) w.venues.add(vid);
    windowOf.set(eid, w);
  }
  const firstDate = [...windowOf.values()].reduce(
    (min, w) => (w.from < min ? w.from : min),
    uniqueAll[0]!.date,
  );
  const existing =
    eventIds.length > 0
      ? (
          await tx.cultureShow.findMany({
            where: { eventId: { in: eventIds }, date: { gte: new Date(`${firstDate}T00:00:00Z`) } },
            select: {
              id: true,
              eventId: true,
              venueId: true,
              date: true,
              startTime: true,
              endTime: true,
              price: true,
              status: true,
              note: true,
              extra: true,
            },
            take: CULTURE_LIMITS.shows + 1,
          })
        ).filter((e) => {
          const w = windowOf.get(e.eventId);
          return w !== undefined && day(e.date) >= w.from && w.venues.has(e.venueId);
        })
      : [];
  // The slot of a show: the same event, hall, date and start is the same show. A replace keeps the old row
  // (and a status set in the cabinet) when the file has it again, and an add skips it.
  const oldBySlot = new Map<string, (typeof existing)[number]>();
  for (const e of existing) {
    const sk = slotOf(e.eventId, e.venueId, day(e.date), e.startTime);
    if (!oldBySlot.has(sk)) oldBySlot.set(sk, e);
  }
  const keptIds = new Set<string>();
  const toUpdate: {
    id: string;
    endTime: string;
    price: string;
    note: string;
    extra: Record<string, unknown>;
    status: ShowStatus | null;
  }[] = [];
  const unique: ShowImportRow[] = [];
  for (const r of uniqueAll) {
    const eid = eventBy.get(r.event.toLowerCase())?.id;
    const vid = venueBy.get(r.venue.toLowerCase())?.id;
    const old = eid && vid ? oldBySlot.get(slotOf(eid, vid, r.date, r.startTime)) : undefined;
    if (!old || keptIds.has(old.id)) {
      unique.push(r);
    } else if (mode === 'add') {
      report.duplicates++;
    } else {
      keptIds.add(old.id);
      // An empty cell never wipes what the cabinet stored (as with the status).
      const price = r.price !== '' ? r.price : old.price;
      const note = r.note !== '' ? r.note : old.note;
      const filled = Object.fromEntries(
        Object.entries(r.extra).filter(([, v]) => v !== null && v !== ''),
      );
      const extra = { ...((old.extra ?? {}) as Record<string, unknown>), ...filled };
      if (
        old.endTime !== r.endTime ||
        old.price !== price ||
        old.note !== note ||
        (r.status !== null && old.status !== r.status) ||
        JSON.stringify(old.extra ?? {}) !== JSON.stringify(extra)
      ) {
        toUpdate.push({ id: old.id, endTime: r.endTime, price, note, extra, status: r.status });
        report.updatedShows++;
        if (old.status !== 'scheduled' || old.note !== '') report.updatedMarked++;
      }
    }
  }
  const stale = mode === 'replace' ? existing.filter((e) => !keptIds.has(e.id)) : [];
  const created = unique.length;
  const total = await tx.cultureShow.count();
  if (total - stale.length + created > CULTURE_LIMITS.shows) {
    throw new AppError(409, 'show_limit', 'Забагато сеансів: перевищено ліміт закладу');
  }
  report.shows = created + keptIds.size;
  report.removed = stale.length;
  report.removedMarked = stale.filter((s) => s.status !== 'scheduled' || s.note !== '').length;
  if (stale.length > 0) {
    const dates = stale.map((e) => day(e.date)).sort();
    report.removedFrom = dates[0]!;
    report.removedTo = dates[dates.length - 1]!;
    const names = new Map([...eventBy.values()].map((e) => [e.id, e.title]));
    report.removedEvents = [...new Set(stale.map((e) => names.get(e.eventId) ?? ''))]
      .filter(Boolean)
      .slice(0, 20);
  }
  report.ok = true;
  if (!write) return report;
  // The cabinet confirmed the plan it saw: a file or a poster that changed since is a new question, not a write.
  if (opts.expectedRemoved !== undefined && opts.expectedRemoved !== report.removed) {
    throw new AppError(
      409,
      'import_changed',
      'Афіша змінилась після перевірки файлу: перевірте файл ще раз',
    );
  }

  const venueIds = new Map(venueRows.map((v) => [v.name.toLowerCase(), v.id]));
  let vOrder =
    (await tx.cultureVenue.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1;
  for (const [k, name] of newVenues) {
    const v = await tx.cultureVenue.create({
      // The tenant client sets organizationId again from the session.
      data: { organizationId: '', branchId: active.id, name, sortOrder: ++vOrder },
      select: { id: true },
    });
    venueIds.set(k, v.id);
  }
  const ids = new Map(eventRows.map((e) => [e.title.toLowerCase(), e.id]));
  let eOrder =
    (await tx.cultureEvent.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1;
  for (const [k, f] of newEvents) {
    const e = await tx.cultureEvent.create({
      data: {
        organizationId: '',
        branchId: active.id,
        title: f.title,
        kind: f.kind,
        ageLimit: f.age,
        durationMin: f.duration,
        sortOrder: ++eOrder,
      },
      select: { id: true },
    });
    ids.set(k, e.id);
  }
  for (const [k, f] of changed) {
    await tx.cultureEvent.updateMany({
      where: { id: ids.get(k)! },
      data: {
        ...(f.kind !== '' ? { kind: f.kind } : {}),
        ...(f.age !== '' ? { ageLimit: f.age } : {}),
        ...(f.duration !== null ? { durationMin: f.duration } : {}),
      },
    });
  }
  if (stale.length > 0) {
    await tx.cultureShow.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } });
  }
  for (const u of toUpdate) {
    await tx.cultureShow.updateMany({
      where: { id: u.id },
      data: {
        endTime: u.endTime,
        price: u.price,
        note: u.note,
        extra: u.extra as Prisma.InputJsonValue,
        // The status only when the file gives one: an empty cell never undoes a cancellation of the cabinet.
        ...(u.status !== null ? { status: u.status } : {}),
      },
    });
  }
  const data: Prisma.CultureShowCreateManyInput[] = unique.map((r) => ({
    organizationId: '',
    branchId: active.id,
    eventId: ids.get(r.event.toLowerCase())!,
    venueId: venueIds.get(r.venue.toLowerCase())!,
    date: new Date(`${r.date}T00:00:00Z`),
    startTime: r.startTime,
    endTime: r.endTime,
    price: r.price,
    status: (r.status ?? 'scheduled') satisfies ShowStatus,
    note: r.note,
    extra: r.extra as Prisma.InputJsonValue,
  }));
  for (let i = 0; i < data.length; i += 1000) {
    await tx.cultureShow.createMany({ data: data.slice(i, i + 1000) });
  }
  return report;
}
