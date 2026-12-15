// Excel import planning and commit (ADR 0004). No Fastify here: the service takes the tenant-scoped
// client (or the one of an interactive transaction), so it can only ever see the caller's
// organization. The rows are hostile input: every one is re-validated.
import { createHash } from 'node:crypto';
import {
  DAYS_COUNT,
  DOCTOR_LIMITS,
  IMPORT_LIMITS,
  issue,
  validateImportRow,
  type DoctorImportPreview,
  type ImportIssue,
  type ImportRow,
  type ImportSummary,
} from '@medtablo/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { AppError } from '../http-errors.js';
import type { tenantDb } from '../auth/index.js';
import { branchWhere, type ActiveBranch } from '../switcher/active-branch.js';

type Db = ReturnType<typeof tenantDb>;
/** What the planner needs: the scoped client or its interactive-transaction twin. */
export type ImportDb = Pick<Db, 'doctor' | 'floor'>;

interface Fields {
  spec: string;
  name: string;
  cabinet: string;
  hours: string[];
  note: string;
}
interface Existing extends Fields {
  id: string;
  floorId: string | null;
  isOff: boolean;
  sortOrder: number;
  updatedAt: Date;
}
interface Add {
  data: Fields & { floorId: string; branchId: string | null; isOff: boolean; sortOrder: number };
}
interface Update {
  id: string;
  data: Partial<Fields & { floorId: string; isOff: boolean; sortOrder: number }>;
}
/** One valid, non-duplicate file row with its resolved floor and normalised match keys. */
interface Item {
  row: ImportRow;
  fields: Fields;
  floorId: string | null;
  key: string;
  specKey: string;
}
/** The current state of the organization the rows are planned against. */
interface State {
  floors: { id: string; number: number; branchId: string | null }[];
  /** Every doctor of the organization: the limit is per organization, not per branch. */
  organizationDoctors: number;
  doctors: Existing[];
  token: string;
  floorByNumber: Map<number, string>;
  defaultFloor: { id: string; number: number; branchId: string | null };
}
export interface Plan {
  token: string;
  adds: Add[];
  updates: Update[];
  unchanged: number;
  removes: Existing[];
  errors: ImportIssue[];
  warnings: ImportIssue[];
  limitExceeded: boolean;
  existingCount: number;
}

const normText = (s: string) =>
  s.normalize('NFC').toLocaleLowerCase('uk').replace(/\s+/g, ' ').trim();
const sameHours = (a: string[], b: string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
const asHours = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.map((x) => (typeof x === 'string' ? x : ''))
    : Array<string>(DAYS_COUNT).fill('');
const pushTo = <K, V>(m: Map<K, V[]>, k: K, v: V) => (m.get(k) ?? m.set(k, []).get(k)!).push(v);

/**
 * The preview token: a hash of the database state only (doctors with their updatedAt, floors).
 * It is not bound to the uploaded rows on purpose: the commit re-plans the rows it receives, so a
 * stale or foreign token can only fail with 409 import_stale, never apply something else (ADR 0004).
 */
function stateToken(doctors: Existing[], floors: State['floors'], active: ActiveBranch): string {
  return createHash('sha256')
    .update(
      [
        `b:${active.id ?? ''}`,
        ...doctors.map((d) => `d:${d.id}:${d.updatedAt.getTime()}`).sort(),
        ...floors.map((f) => `f:${f.id}:${f.number}`).sort(),
      ].join('\n'),
    )
    .digest('hex');
}

async function loadState(db: ImportDb, active: ActiveBranch): Promise<State> {
  // Only the active branch is planned against: floors are resolved by number inside it, matching
  // and "remove missing" never reach the doctors of another branch (R2.3).
  const inActive = branchWhere(active);
  const floors = await db.floor.findMany({
    where: inActive,
    select: { id: true, number: true, branchId: true },
    orderBy: [{ number: 'asc' }, { id: 'asc' }],
  });
  if (floors.length === 0) {
    throw new AppError(409, 'no_floors', 'Спочатку додайте поверх у розділі «Поверхи»');
  }
  const organizationDoctors = await db.doctor.count();
  const doctors = (await db.doctor.findMany({
    where: inActive,
    select: {
      id: true,
      floorId: true,
      spec: true,
      name: true,
      cabinet: true,
      hours: true,
      note: true,
      isOff: true,
      sortOrder: true,
      updatedAt: true,
    },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  })) as unknown as Existing[];
  for (const d of doctors) d.hours = asHours(d.hours);
  const floorByNumber = new Map(floors.map((f) => [f.number, f.id]));
  const defaultFloor = floors.find((f) => f.number === 1) ?? floors[0]!;
  return {
    floors,
    organizationDoctors,
    doctors,
    token: stateToken(doctors, floors, active),
    floorByNumber,
    defaultFloor,
  };
}

/** Re-validates every row (hostile input), resolves floors, rejects duplicates inside the file. */
function collectItems(
  rows: readonly ImportRow[],
  floorByNumber: State['floorByNumber'],
  errors: ImportIssue[],
): Item[] {
  const items: Item[] = [];
  const seen = new Map<string, number>();
  for (const row of rows) {
    const v = validateImportRow(row);
    let bad = false;
    if (!v.ok) {
      errors.push(...v.issues);
      bad = true;
    }
    let floorId: string | null = null;
    if (row.floor !== null) {
      floorId = floorByNumber.get(row.floor) ?? null;
      if (!floorId) {
        errors.push(
          issue(
            'floor_unknown',
            row.row,
            `поверх ${row.floor} не існує: додайте його в розділі «Поверхи»`,
          ),
        );
        bad = true;
      }
    }
    if (bad || !v.ok) continue;
    const key = normText(v.value.name);
    const specKey = normText(v.value.spec);
    const dup = `${key}|${specKey}`;
    const first = seen.get(dup);
    if (first !== undefined) {
      errors.push(
        issue(
          'duplicate_row',
          row.row,
          `повторює рядок ${first} (той самий лікар і спеціальність)`,
        ),
      );
      continue;
    }
    seen.set(dup, row.row);
    items.push({ row, fields: v.value, floorId, key, specKey });
  }
  return items;
}

/**
 * Matches file rows to existing doctors, inside the organization only. Pass 1: name + specialty.
 * Pass 2: name alone when exactly one file row and one existing doctor are left with it.
 */
function matchItems(items: Item[], doctors: Existing[]): Map<Item, Existing> {
  const pairOf = new Map<Item, Existing>();
  const taken = new Set<string>();
  const byKey = new Map<string, Existing[]>();
  for (const d of doctors) pushTo(byKey, `${normText(d.name)}|${normText(d.spec)}`, d);
  for (const it of items) {
    const cand = byKey.get(`${it.key}|${it.specKey}`)?.find((d) => !taken.has(d.id));
    if (cand) {
      pairOf.set(it, cand);
      taken.add(cand.id);
    }
  }
  const freeFile = new Map<string, Item[]>();
  for (const it of items) if (!pairOf.has(it)) pushTo(freeFile, it.key, it);
  const freeDocs = new Map<string, Existing[]>();
  for (const d of doctors) if (!taken.has(d.id)) pushTo(freeDocs, normText(d.name), d);
  for (const [k, fileRows] of freeFile) {
    const docs = freeDocs.get(k);
    if (fileRows.length === 1 && docs?.length === 1) pairOf.set(fileRows[0]!, docs[0]!);
  }
  return pairOf;
}

/** What to add / change, from the matched pairs. A file never clears a field's "off" flag. */
function buildChanges(
  items: Item[],
  pairOf: Map<Item, Existing>,
  state: State,
): Pick<Plan, 'adds' | 'updates' | 'unchanged'> & { withoutFloor: number } {
  // Next sortOrder per floor, from the whole current state (doctors being removed included:
  // gaps are harmless, ordering stays stable).
  const nextSort = new Map<string, number>();
  for (const d of state.doctors) {
    if (d.floorId) nextSort.set(d.floorId, Math.max(nextSort.get(d.floorId) ?? 0, d.sortOrder + 1));
  }
  const takeSort = (floorId: string) => {
    const n = nextSort.get(floorId) ?? 0;
    nextSort.set(floorId, n + 1);
    return n;
  };
  // A new doctor sits in the branch of its floor.
  const floorBranch = new Map(state.floors.map((f) => [f.id, f.branchId]));
  const adds: Add[] = [];
  const updates: Update[] = [];
  let unchanged = 0;
  let withoutFloor = 0;
  for (const it of items) {
    const cur = pairOf.get(it);
    const f = it.fields;
    if (cur) {
      const data: Update['data'] = {};
      if (f.spec !== cur.spec) data.spec = f.spec;
      if (f.name !== cur.name) data.name = f.name;
      if (f.cabinet !== cur.cabinet) data.cabinet = f.cabinet;
      if (f.note !== cur.note) data.note = f.note;
      if (!sameHours(f.hours, cur.hours)) data.hours = f.hours;
      if (it.row.isOff === true && !cur.isOff) data.isOff = true;
      if (it.floorId !== null && it.floorId !== cur.floorId) {
        data.floorId = it.floorId;
        data.sortOrder = takeSort(it.floorId);
      }
      if (Object.keys(data).length === 0) unchanged++;
      else updates.push({ id: cur.id, data });
    } else {
      if (it.floorId === null) withoutFloor++;
      const floorId = it.floorId ?? state.defaultFloor.id;
      adds.push({
        data: {
          ...f,
          floorId,
          branchId: floorBranch.get(floorId) ?? null,
          isOff: it.row.isOff === true,
          sortOrder: takeSort(floorId),
        },
      });
    }
  }
  return { adds, updates, unchanged, withoutFloor };
}

/** Builds the full plan from the rows and the current state; writes nothing. */
export async function planImport(
  db: ImportDb,
  rows: readonly ImportRow[],
  deleteMissing: boolean,
  active: ActiveBranch,
): Promise<Plan> {
  const state = await loadState(db, active);
  const errors: ImportIssue[] = [];
  const warnings: ImportIssue[] = [];
  const items = collectItems(rows, state.floorByNumber, errors);
  const pairOf = matchItems(items, state.doctors);
  const { withoutFloor, ...changes } = buildChanges(items, pairOf, state);
  if (withoutFloor > 0) {
    warnings.push(
      issue(
        'floor_defaulted',
        null,
        `Нових лікарів без поверху: ${withoutFloor}. Їх буде додано на поверх ${state.defaultFloor.number}`,
      ),
    );
  }
  const matched = new Set([...pairOf.values()].map((d) => d.id));
  const removes = deleteMissing ? state.doctors.filter((d) => !matched.has(d.id)) : [];
  return {
    token: state.token,
    ...changes,
    removes,
    errors,
    warnings,
    limitExceeded:
      state.organizationDoctors + changes.adds.length - removes.length >
      DOCTOR_LIMITS.perOrganization,
    existingCount: state.doctors.length,
  };
}

export function summarize(plan: Plan, total: number): ImportSummary {
  return {
    total,
    add: plan.adds.length,
    update: plan.updates.length,
    unchanged: plan.unchanged,
    remove: plan.removes.length,
    errors: plan.errors.length,
    warnings: plan.warnings.length,
    limitExceeded: plan.limitExceeded,
  };
}

const byRow = (a: ImportIssue, b: ImportIssue) =>
  (a.row ?? 0) - (b.row ?? 0) || (a.code < b.code ? -1 : 1);

export function toPreview(plan: Plan, total: number): DoctorImportPreview {
  const errors = [...plan.errors].sort(byRow);
  return {
    previewToken: plan.token,
    summary: summarize(plan, total),
    errors: errors.slice(0, IMPORT_LIMITS.issues),
    warnings: plan.warnings.slice(0, IMPORT_LIMITS.issues),
    issuesTruncated:
      errors.length > IMPORT_LIMITS.issues || plan.warnings.length > IMPORT_LIMITS.issues,
    removed: plan.removes
      .slice(0, IMPORT_LIMITS.removedListed)
      .map((d) => ({ id: d.id, name: d.name, spec: d.spec })),
  };
}

/** Applies a plan inside the caller's transaction. Never called with errors. */
export async function applyPlan(tx: Pick<Db, 'doctor'>, plan: Plan): Promise<void> {
  if (plan.removes.length > 0) {
    await tx.doctor.deleteMany({ where: { id: { in: plan.removes.map((d) => d.id) } } });
  }
  for (const u of plan.updates) {
    await tx.doctor.updateMany({
      where: { id: u.id },
      data: u.data as Prisma.DoctorUncheckedUpdateManyInput,
    });
  }
  if (plan.adds.length > 0) {
    // The tenant extension overwrites organizationId for createMany (checked by the isolation test).
    await tx.doctor.createMany({
      data: plan.adds.map((a) => ({ ...a.data, organizationId: '' })),
    });
  }
}
