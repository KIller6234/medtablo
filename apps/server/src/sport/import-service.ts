// The import of the sessions (ADR 0052, ADR 0004): the browser sends the parsed matrix; the server checks
// every row against the session schema of the core, maps the section and venue names and writes everything in
// ONE serializable transaction or nothing (a bad row is reported by number and nothing is written).
import {
  parseSessionMatrix,
  SPORT_LIMITS,
  SPORT_PRODUCT,
  type SessionImportRow,
  type SportIssue,
} from '@medtablo/shared';
import type { tenantDb } from '../auth/index.js';
import type { Prisma } from '../generated/prisma/client.js';
import { customFieldsOf } from '../sectors/custom-fields.js';
import { AppError } from '../http-errors.js';
import { inBranch, type ActiveBranch } from '../switcher/active-branch.js';

type Db = Pick<
  ReturnType<typeof tenantDb>,
  'sportSection' | 'sportVenue' | 'sportSession' | 'sportChange' | 'customField'
>;
export type SportImportMode = 'replace' | 'add';

export interface SportImportReport {
  ok: boolean;
  rows: number;
  sessions: number;
  newSections: string[];
  newVenues: string[];
  sections: number;
  venues: number;
  updatedSections: number;
  /** Sessions deleted by a replace (a session that stays, with its changes, is not counted). */
  removed: number;
  /** Changes of a date that go with the deleted sessions: the cabinet asks before they are lost. */
  removedChanges: number;
  /** Rows repeated in the file or, with `add`, already in the schedule (skipped). */
  duplicates: number;
  errors: SportIssue[];
  truncated: boolean;
}

const key = (r: SessionImportRow) =>
  [
    r.section.toLowerCase(),
    r.venue.toLowerCase(),
    r.weekday,
    r.startTime,
    r.endTime,
    r.week,
    r.coach,
    r.note,
    JSON.stringify(r.extra),
  ].join('\u0000');

interface SectionFacts {
  name: string;
  ageFrom: number | null;
  ageTo: number | null;
  level: string;
  firstRow: number;
}

/** Plans (and with `write` performs) an import inside the caller's transaction. */
export async function runSportImport(
  tx: Db,
  matrix: readonly (readonly unknown[])[],
  mode: SportImportMode,
  active: ActiveBranch,
  write: boolean,
  opts: { expectedRemoved?: number | undefined; expectedRemovedChanges?: number | undefined } = {},
): Promise<SportImportReport> {
  const custom = await customFieldsOf(tx, SPORT_PRODUCT);
  const parsed = parseSessionMatrix(custom, matrix);
  const report: SportImportReport = {
    ok: false,
    rows: parsed.rowCount,
    sessions: 0,
    newSections: [],
    newVenues: [],
    sections: 0,
    venues: 0,
    updatedSections: 0,
    removed: 0,
    removedChanges: 0,
    duplicates: 0,
    errors: [...parsed.errors],
    truncated: parsed.truncated,
  };
  if (report.errors.length > 0) return report;
  if (parsed.sessions.length === 0) {
    report.errors.push({ row: 0, key: null, code: 'empty_file' });
    return report;
  }

  // Names are unique in the whole organization (case-insensitive), so all of them are looked at.
  const [sectionRows, venueRows] = await Promise.all([
    tx.sportSection.findMany({
      select: { id: true, name: true, branchId: true, ageMin: true, ageMax: true, level: true },
      take: SPORT_LIMITS.sections + 1,
    }),
    tx.sportVenue.findMany({
      select: { id: true, name: true, branchId: true },
      take: SPORT_LIMITS.venues + 1,
    }),
  ]);
  const sectionBy = new Map(sectionRows.map((s) => [s.name.toLowerCase(), s]));
  const venueBy = new Map(venueRows.map((v) => [v.name.toLowerCase(), v]));
  const sections = new Map<string, SectionFacts>();
  const venues = new Map<string, string>();
  const bad = (row: number, k: string, code: string) => {
    if (report.errors.length < 100) report.errors.push({ row, key: k, code });
  };
  for (const r of parsed.sessions) {
    const sk = r.section.toLowerCase();
    const vk = r.venue.toLowerCase();
    const s = sectionBy.get(sk);
    if (s && !inBranch(active, s.branchId)) bad(r.row, 'section', 'section_other_branch');
    const v = venueBy.get(vk);
    if (v && !inBranch(active, v.branchId)) bad(r.row, 'venue', 'venue_other_branch');
    if (!venues.has(vk)) venues.set(vk, r.venue);
    const f = sections.get(sk);
    if (f) {
      f.ageFrom ??= r.ageFrom;
      f.ageTo ??= r.ageTo;
      f.level ||= r.level;
    } else {
      sections.set(sk, {
        name: r.section,
        ageFrom: r.ageFrom,
        ageTo: r.ageTo,
        level: r.level,
        firstRow: r.row,
      });
    }
  }
  // The age of an existing section after the file: an empty cell keeps the stored value, and the result must still be a range.
  for (const [sk, f] of sections) {
    const s = sectionBy.get(sk);
    if (!s) continue;
    const min = f.ageFrom ?? s.ageMin;
    const max = f.ageTo ?? s.ageMax;
    if (min !== null && max !== null && min > max) bad(f.firstRow, 'age_from', 'age_order');
  }
  if (report.errors.length > 0) return report;
  const newSections = [...sections].filter(([k]) => !sectionBy.has(k));
  const newVenues = [...venues].filter(([k]) => !venueBy.has(k));
  if (sectionRows.length + newSections.length > SPORT_LIMITS.sections) {
    throw new AppError(409, 'section_limit', 'Забагато секцій: перевищено ліміт закладу');
  }
  if (venueRows.length + newVenues.length > SPORT_LIMITS.venues) {
    throw new AppError(409, 'venue_limit', 'Забагато залів: перевищено ліміт закладу');
  }

  const seen = new Set<string>();
  const uniqueAll: SessionImportRow[] = [];
  for (const r of parsed.sessions) {
    const k = key(r);
    if (seen.has(k)) report.duplicates++;
    else {
      seen.add(k);
      uniqueAll.push(r);
    }
  }
  const changed = [...sections].filter(([k, f]) => {
    const s = sectionBy.get(k);
    return (
      s &&
      ((f.ageFrom !== null && f.ageFrom !== s.ageMin) ||
        (f.ageTo !== null && f.ageTo !== s.ageMax) ||
        (f.level !== '' && f.level !== s.level))
    );
  });
  report.newSections = newSections.map(([, f]) => f.name);
  report.newVenues = newVenues.map(([, name]) => name);
  report.sections = sections.size;
  report.venues = venues.size;
  report.updatedSections = changed.length;

  const sectionIds = [...sections.keys()]
    .map((k) => sectionBy.get(k)?.id)
    .filter((id): id is string => id !== undefined);
  // The slot of a session: the same section, hall, day, time and week is the same session. A replace keeps the
  // old row (with its changes of a date) when the file has it again, and an add skips it.
  const existing =
    sectionIds.length > 0
      ? await tx.sportSession.findMany({
          where: { sectionId: { in: sectionIds } },
          select: {
            id: true,
            sectionId: true,
            venueId: true,
            weekday: true,
            startTime: true,
            endTime: true,
            week: true,
            coach: true,
            note: true,
            extra: true,
          },
          take: SPORT_LIMITS.sessions + 1,
        })
      : [];
  const slot = (sectionId: string, venueId: string, r: SessionImportRow) =>
    [sectionId, venueId, r.weekday, r.startTime, r.endTime, r.week].join('\u0000');
  const oldBySlot = new Map<string, (typeof existing)[number]>();
  for (const e of existing) {
    const sk = [e.sectionId, e.venueId, e.weekday, e.startTime, e.endTime, e.week].join('\u0000');
    if (!oldBySlot.has(sk)) oldBySlot.set(sk, e);
  }
  const keptIds = new Set<string>();
  const toUpdate: { id: string; row: SessionImportRow }[] = [];
  const unique: SessionImportRow[] = [];
  for (const r of uniqueAll) {
    const sid = sectionBy.get(r.section.toLowerCase())?.id;
    const vid = venueBy.get(r.venue.toLowerCase())?.id;
    const old = sid && vid ? oldBySlot.get(slot(sid, vid, r)) : undefined;
    if (!old || keptIds.has(old.id)) {
      unique.push(r);
    } else if (mode === 'add') {
      report.duplicates++;
    } else {
      keptIds.add(old.id);
      if (
        old.coach !== r.coach ||
        old.note !== r.note ||
        JSON.stringify(old.extra ?? {}) !== JSON.stringify(r.extra)
      ) {
        toUpdate.push({ id: old.id, row: r });
      }
    }
  }
  const staleIds =
    mode === 'replace' ? existing.filter((e) => !keptIds.has(e.id)).map((e) => e.id) : [];
  const created = unique.length;
  const total = await tx.sportSession.count();
  if (total - staleIds.length + created > SPORT_LIMITS.sessions) {
    throw new AppError(409, 'session_limit', 'Забагато занять: перевищено ліміт закладу');
  }
  report.sessions = created + keptIds.size;
  report.removed = staleIds.length;
  report.removedChanges =
    staleIds.length > 0
      ? await tx.sportChange.count({ where: { sessionId: { in: staleIds } } })
      : 0;
  report.ok = true;
  if (!write) return report;
  // A replace removes rows: it is written only against the counts the cabinet showed (both are required).
  if (
    mode === 'replace' &&
    (opts.expectedRemoved !== report.removed ||
      opts.expectedRemovedChanges !== report.removedChanges)
  ) {
    throw new AppError(
      409,
      'import_changed',
      'Розклад змінився після перевірки файлу: перевірте файл ще раз',
    );
  }

  const venueIds = new Map(venueRows.map((v) => [v.name.toLowerCase(), v.id]));
  let vOrder = (await tx.sportVenue.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1;
  for (const [k, name] of newVenues) {
    const v = await tx.sportVenue.create({
      // The tenant client sets organizationId again from the session.
      data: { organizationId: '', branchId: active.id, name, sortOrder: ++vOrder },
      select: { id: true },
    });
    venueIds.set(k, v.id);
  }
  const ids = new Map(sectionRows.map((s) => [s.name.toLowerCase(), s.id]));
  let sOrder =
    (await tx.sportSection.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1;
  for (const [k, f] of newSections) {
    const s = await tx.sportSection.create({
      data: {
        organizationId: '',
        branchId: active.id,
        name: f.name,
        ageMin: f.ageFrom,
        ageMax: f.ageTo,
        level: f.level,
        sortOrder: ++sOrder,
      },
      select: { id: true },
    });
    ids.set(k, s.id);
  }
  for (const [k, f] of changed) {
    await tx.sportSection.updateMany({
      where: { id: ids.get(k)! },
      data: {
        ...(f.ageFrom !== null ? { ageMin: f.ageFrom } : {}),
        ...(f.ageTo !== null ? { ageMax: f.ageTo } : {}),
        ...(f.level !== '' ? { level: f.level } : {}),
      },
    });
  }
  if (staleIds.length > 0) {
    await tx.sportChange.deleteMany({ where: { sessionId: { in: staleIds } } });
    await tx.sportSession.deleteMany({ where: { id: { in: staleIds } } });
  }
  for (const u of toUpdate) {
    await tx.sportSession.updateMany({
      where: { id: u.id },
      data: { coach: u.row.coach, note: u.row.note, extra: u.row.extra as Prisma.InputJsonValue },
    });
  }
  const data: Prisma.SportSessionCreateManyInput[] = unique.map((r) => ({
    organizationId: '',
    branchId: active.id,
    sectionId: ids.get(r.section.toLowerCase())!,
    venueId: venueIds.get(r.venue.toLowerCase())!,
    weekday: r.weekday,
    startTime: r.startTime,
    endTime: r.endTime,
    coach: r.coach,
    week: r.week,
    note: r.note,
    extra: r.extra as Prisma.InputJsonValue,
  }));
  for (let i = 0; i < data.length; i += 1000) {
    await tx.sportSession.createMany({ data: data.slice(i, i + 1000) });
  }
  return report;
}
