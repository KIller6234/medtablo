import {
  BUILTIN_CODES,
  FALLBACK_LANG,
  MAX_PLAYER_LANGUAGES,
  STRING_KEYS,
  TRANSLATION_FIELDS,
  applyTranslationPatch,
  buildLocaleFiles,
  cleanStrings,
  cleanTranslations,
  countCleanedFields,
  countTranslatedOf,
  DOCTOR_LIMITS,
  FLOOR_LIMITS,
  effectiveLangs,
  parseLocaleFolder,
  planLocaleImport,
  planStringsPatch,
  resolveStrings,
  toLangRotation,
  type ImportMode,
  type ImportPlan,
  type ParsedFolder,
  type LanguageListItem,
  type LocaleExport,
  type LocaleImportCommit,
  type LocaleImportPreview,
  type TranslationKind,
  type TranslationsPatch,
} from '@medtablo/shared';
import { AppError } from '../http-errors.js';
import { ensureSettings } from '../settings/ensure.js';
import type { forOrganization } from '../tenant.js';
import { isUniqueViolation } from '../tx-errors.js';
import type { BranchScope } from '../switcher/active-branch.js';

/** A tenant-scoped client or transaction (every query is already limited to one organization). */
export type Scoped = ReturnType<typeof forOrganization>;
type Tx = Parameters<Parameters<Scoped['$transaction']>[0]>[0];

export const UK_NAME = 'Українська';
/** The floors/doctors of the caller: `{}` = all of the clinic (`userBranchScope().rows`). */
type RowScope = Partial<BranchScope['rows']>;
const isBuiltin = (code: string) => (BUILTIN_CODES as readonly string[]).includes(code);
const LIST_CAP = 100;

export const langNotFound = () => new AppError(404, 'not_found', 'Мову не знайдено');
const baseLang = () =>
  new AppError(400, 'language_base', 'Українська — вихідна мова: її переклади не зберігаються');

/** Rows of one request are read in one pass, so a write always sees a consistent set. */
const SERIALIZABLE = { isolationLevel: 'Serializable', timeout: 30_000 } as const;

interface LangRow {
  code: string;
  name: string;
  enabled: boolean;
  builtin: boolean;
  strings: unknown;
}

/** Counters of "translated / total" for the languages of the list, computed in one pass over the rows. */
async function translationCounters(db: Scoped, codes: string[], own: RowScope) {
  const doctors = Object.fromEntries(codes.map((c) => [c, { done: 0, total: 0 }]));
  const floors = Object.fromEntries(codes.map((c) => [c, { done: 0, total: 0 }]));
  const doctorRows = await db.doctor.findMany({
    where: own,
    select: { spec: true, name: true, note: true, translations: true },
    take: DOCTOR_LIMITS.perOrganization,
  });
  for (const d of doctorRows) {
    const cleaned = cleanTranslations(d.translations, 'doctor');
    for (const c of codes) {
      const n = countCleanedFields(
        'doctor',
        { spec: d.spec, name: d.name, note: d.note },
        cleaned,
        c,
      );
      doctors[c]!.done += n.done;
      doctors[c]!.total += n.total;
    }
  }
  const floorRows = await db.floor.findMany({
    where: own,
    select: { name: true, shelter: true, translations: true },
    take: FLOOR_LIMITS.perOrganization,
  });
  for (const f of floorRows) {
    const cleaned = cleanTranslations(f.translations, 'floor');
    for (const c of codes) {
      const n = countCleanedFields('floor', { name: f.name, shelter: f.shelter }, cleaned, c);
      floors[c]!.done += n.done;
      floors[c]!.total += n.total;
    }
  }
  return { doctors, floors };
}

const source = (code: string, c: { done: number; total: number }) =>
  code === FALLBACK_LANG ? { done: c.total, total: c.total } : c;

/** Languages of the organization, Ukrainian first (a synthetic row when none is stored). */
export async function listLanguages(
  db: Scoped,
  only?: string,
  own: RowScope = {},
): Promise<LanguageListItem[]> {
  const [rows, settings] = await Promise.all([
    db.language.findMany({
      orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
      select: { code: true, name: true, enabled: true, builtin: true, strings: true },
      take: LIST_CAP,
    }),
    db.settings.findFirst({ select: { langRotation: true } }),
  ]);
  const all: LangRow[] = [...rows];
  if (!all.some((l) => l.code === FALLBACK_LANG)) {
    all.push({ code: FALLBACK_LANG, name: UK_NAME, enabled: true, builtin: true, strings: {} });
  }
  all.sort((a, b) => Number(b.code === FALLBACK_LANG) - Number(a.code === FALLBACK_LANG));
  const shown = only ? all.filter((l) => l.code === only) : all;
  const codes = shown.map((l) => l.code);
  const counters = await translationCounters(db, codes, own);
  const rotation = effectiveLangs(
    toLangRotation(settings?.langRotation).langs,
    all.filter((l) => l.enabled).map((l) => l.code),
  );
  return shown.map((l) => ({
    code: l.code,
    name: l.name,
    enabled: l.enabled,
    builtin: l.builtin,
    inRotation: l.enabled && rotation.includes(l.code),
    strings: { done: countTranslatedOf(l.code, l.strings), total: STRING_KEYS.length },
    // Ukrainian is the source: nothing to translate, so it is always complete.
    doctors: source(l.code, counters.doctors[l.code]!),
    floors: source(l.code, counters.floors[l.code]!),
  }));
}

export async function createLanguage(
  db: Scoped,
  input: { code: string; name: string },
): Promise<LanguageListItem> {
  try {
    await db.$transaction(async (tx) => {
      if (await tx.language.findFirst({ where: { code: input.code }, select: { id: true } })) {
        throw new AppError(409, 'language_exists', 'Мова з таким кодом уже є');
      }
      // Hard limit: Serializable makes two parallel creations at the limit conflict.
      if ((await tx.language.count()) >= MAX_PLAYER_LANGUAGES) {
        throw new AppError(409, 'language_limit', 'Досягнуто ліміт кількості мов');
      }
      await tx.language.create({
        data: {
          organizationId: '', // set by the tenant extension
          code: input.code,
          name: input.name,
          strings: {},
          enabled: true,
          builtin: isBuiltin(input.code),
        },
      });
    }, SERIALIZABLE);
  } catch (e) {
    if (isUniqueViolation(e))
      throw new AppError(409, 'language_exists', 'Мова з таким кодом уже є');
    throw e;
  }
  const [item] = await listLanguages(db, input.code);
  if (!item) throw langNotFound();
  return item;
}

/** Returns false when nothing changed (no write, no journal row). */
export async function updateLanguage(
  db: Scoped,
  code: string,
  patch: { name?: string | undefined; enabled?: boolean | undefined },
): Promise<{ changed: boolean; item: LanguageListItem }> {
  const changed = await db.$transaction(async (tx) => {
    const row = await tx.language.findFirst({
      where: { code },
      select: { name: true, enabled: true, builtin: true },
    });
    if (!row) throw langNotFound();
    const nameChanged = patch.name !== undefined && patch.name !== row.name;
    if (nameChanged && row.builtin) {
      throw new AppError(400, 'language_builtin', 'Назву вбудованої мови змінити не можна');
    }
    const enabledChanged = patch.enabled !== undefined && patch.enabled !== row.enabled;
    if (enabledChanged && code === FALLBACK_LANG) {
      throw new AppError(409, 'language_required', 'Українську мову вимкнути не можна');
    }
    if (!nameChanged && !enabledChanged) return false;
    const { count } = await tx.language.updateMany({
      where: { code },
      data: {
        ...(nameChanged ? { name: patch.name! } : {}),
        ...(enabledChanged ? { enabled: patch.enabled! } : {}),
      },
    });
    if (count === 0) throw langNotFound();
    return true;
  }, SERIALIZABLE);
  const [item] = await listLanguages(db, code);
  if (!item) throw langNotFound();
  return { changed, item };
}

export interface DeleteReport {
  doctors: number;
  floors: number;
  organization: number;
  rotation: number;
}

/** Everything that belonged to the language goes in one Serializable transaction. */
export async function deleteLanguage(
  db: Scoped,
  organizationId: string,
  code: string,
): Promise<DeleteReport> {
  return db.$transaction(async (tx) => {
    const row = await tx.language.findFirst({ where: { code }, select: { builtin: true } });
    if (!row) throw langNotFound();
    if (row.builtin || isBuiltin(code)) {
      throw new AppError(409, 'language_builtin', 'Вбудовану мову видалити не можна');
    }
    const report: DeleteReport = { doctors: 0, floors: 0, organization: 0, rotation: 0 };

    // One tenant-scoped statement per table (not one write per row): `translations - code`, only
    // rows that are objects and hold the key. organizationId is always in the WHERE (raw SQL
    // bypasses the tenant extension).
    report.doctors =
      await tx.$executeRaw`UPDATE "Doctor" SET "translations" = "translations" - ${code}::text, "updatedAt" = now() WHERE "organizationId" = ${organizationId} AND jsonb_typeof("translations") = 'object' AND jsonb_exists("translations", ${code}::text)`;
    report.floors =
      await tx.$executeRaw`UPDATE "Floor" SET "translations" = "translations" - ${code}::text, "updatedAt" = now() WHERE "organizationId" = ${organizationId} AND jsonb_typeof("translations") = 'object' AND jsonb_exists("translations", ${code}::text)`;
    report.organization =
      await tx.$executeRaw`UPDATE "Organization" SET "translations" = "translations" - ${code}::text, "updatedAt" = now() WHERE "id" = ${organizationId} AND jsonb_typeof("translations") = 'object' AND jsonb_exists("translations", ${code}::text)`;

    // Raw SQL bypasses the tenant extension, so it does not reach the realtime hook by itself.
    if (report.doctors + report.floors + report.organization > 0) db.$markWritten();

    // Only the rotation column of Settings, only when the code is in it; never an empty list.
    const settings = await tx.settings.findFirst({ select: { langRotation: true } });
    const stored = settings?.langRotation as { langs?: unknown } | null | undefined;
    if (Array.isArray(stored?.langs) && stored.langs.includes(code)) {
      const current = toLangRotation(settings?.langRotation);
      const langs = current.langs.filter((c) => c !== code);
      await ensureSettings(tx);
      await tx.settings.updateMany({
        where: {},
        data: {
          langRotation: {
            langs: langs.length > 0 ? langs : [FALLBACK_LANG],
            seconds: current.seconds,
          },
        },
      });
      report.rotation = 1;
    }

    const { count } = await tx.language.deleteMany({ where: { code } });
    if (count === 0) throw langNotFound();
    return report;
  }, SERIALIZABLE);
}

/** Overrides of one language and the organization's effective Ukrainian source. */
export async function getStrings(db: Scoped, code: string) {
  const [row, uk] = await Promise.all([
    db.language.findFirst({
      where: { code },
      select: { code: true, name: true, builtin: true, strings: true },
    }),
    db.language.findFirst({ where: { code: FALLBACK_LANG }, select: { strings: true } }),
  ]);
  const found =
    row ?? (code === FALLBACK_LANG ? { code, name: UK_NAME, builtin: true, strings: {} } : null);
  if (!found) throw langNotFound();
  return {
    code: found.code,
    name: found.name,
    builtin: found.builtin,
    own: cleanStrings(found.strings),
    base: resolveStrings(FALLBACK_LANG, uk?.strings),
  };
}

export async function patchStrings(db: Scoped, code: string, patch: Record<string, string>) {
  return db.$transaction(async (tx) => {
    let row = await tx.language.findFirst({ where: { code }, select: { strings: true } });
    if (!row && code === FALLBACK_LANG) {
      // The Ukrainian row may be missing in an old database: create it (built in, always enabled).
      await tx.language.createMany({
        data: [
          { organizationId: '', code, name: UK_NAME, enabled: true, builtin: true, strings: {} },
        ],
        skipDuplicates: true,
      });
      row = await tx.language.findFirst({ where: { code }, select: { strings: true } });
    }
    if (!row) throw langNotFound();
    const plan = planStringsPatch(code, row.strings, patch);
    if (plan.errors.length > 0) {
      throw new AppError(400, 'invalid_strings', 'Деякі рядки не пройшли перевірку', plan.errors);
    }
    if (plan.changed === 0) return { changed: 0, own: plan.next };
    const { count } = await tx.language.updateMany({
      where: { code },
      data: { strings: plan.next },
    });
    if (count === 0) throw langNotFound();
    return { changed: plan.changed, own: plan.next };
  }, SERIALIZABLE);
}

async function requireTranslatable(tx: Pick<Tx, 'language'> | Scoped, code: string) {
  if (code === FALLBACK_LANG) throw baseLang();
  const row = await tx.language.findFirst({ where: { code }, select: { id: true } });
  if (!row) throw langNotFound();
}

const ownOf = (raw: unknown, kind: TranslationKind, code: string): Record<string, string> =>
  cleanTranslations(raw, kind)[code] ?? {};

export async function getTranslations(db: Scoped, code: string, own: RowScope = {}) {
  await requireTranslatable(db, code);
  const [doctors, floors, org] = await Promise.all([
    db.doctor.findMany({
      where: own,
      orderBy: [{ floor: { number: 'asc' } }, { sortOrder: 'asc' }, { id: 'asc' }],
      take: DOCTOR_LIMITS.perOrganization,
      select: {
        id: true,
        spec: true,
        name: true,
        note: true,
        translations: true,
        floor: { select: { number: true } },
      },
    }),
    db.floor.findMany({
      where: own,
      orderBy: [{ number: 'asc' }, { id: 'asc' }],
      take: FLOOR_LIMITS.perOrganization,
      select: { id: true, number: true, name: true, shelter: true, translations: true },
    }),
    db.organization.findFirst({ select: { name: true, subtitle: true, translations: true } }),
  ]);
  if (!org) throw new AppError(404, 'not_found', 'Заклад не знайдено');
  return {
    doctors: doctors.map((d) => ({
      id: d.id,
      floorNumber: d.floor?.number ?? null,
      base: { spec: d.spec, name: d.name, note: d.note },
      own: ownOf(d.translations, 'doctor', code),
    })),
    floors: floors.map((f) => ({
      id: f.id,
      number: f.number,
      base: { name: f.name, shelter: f.shelter },
      own: ownOf(f.translations, 'floor', code),
    })),
    organization: {
      base: { name: org.name, subtitle: org.subtitle },
      own: ownOf(org.translations, 'organization', code),
    },
  };
}

export interface TranslationsResult {
  changed: number;
  doctors: number;
  floors: number;
  organization: number;
}

type Row = { id: string; translations: unknown };

/** Applies the patch to rows of one entity kind; returns how many rows really changed. */
async function applyRows(
  kind: 'doctor' | 'floor',
  code: string,
  patches: { id: string; [field: string]: string | undefined }[],
  load: (ids: string[]) => Promise<Row[]>,
  afterRead: (() => Promise<void>) | undefined,
  save: (id: string, translations: object) => Promise<void>,
): Promise<number> {
  const ids = patches.map((p) => p.id);
  const rows = new Map((await load(ids)).map((r) => [r.id, r]));
  await afterRead?.();
  // Any id that is not ours is "not found": nothing is saved, nothing is revealed.
  if (ids.some((id) => !rows.has(id))) throw new AppError(404, 'not_found', 'Запис не знайдено');
  let changed = 0;
  for (const p of patches) {
    const fields: Record<string, string | undefined> = {};
    for (const f of TRANSLATION_FIELDS[kind]) fields[f] = p[f];
    const r = applyTranslationPatch(rows.get(p.id)!.translations, code, fields, kind);
    if (!r.changed) continue;
    await save(p.id, r.next as object);
    changed += 1;
  }
  return changed;
}

/** Test seam: runs after the rows were read and before they are written (deterministic interleaving). */
export interface TranslationsSeam {
  afterRead?: () => Promise<void>;
}

export async function patchTranslations(
  db: Scoped,
  code: string,
  body: TranslationsPatch,
  seam: TranslationsSeam = {},
  /** КК-6: a row outside the branches of the account is "not found", like a foreign id. */
  own: RowScope = {},
): Promise<TranslationsResult> {
  return db.$transaction(async (tx) => {
    await requireTranslatable(tx, code);
    const doctors = body.doctors
      ? await applyRows(
          'doctor',
          code,
          body.doctors,
          (ids) =>
            tx.doctor.findMany({
              where: { id: { in: ids }, ...own },
              select: { id: true, translations: true },
            }),
          seam.afterRead,
          async (id, translations) => {
            await tx.doctor.updateMany({ where: { id }, data: { translations } });
          },
        )
      : 0;
    const floors = body.floors
      ? await applyRows(
          'floor',
          code,
          body.floors,
          (ids) =>
            tx.floor.findMany({
              where: { id: { in: ids }, ...own },
              select: { id: true, translations: true },
            }),
          seam.afterRead,
          async (id, translations) => {
            await tx.floor.updateMany({ where: { id }, data: { translations } });
          },
        )
      : 0;
    let organization = 0;
    if (body.organization) {
      const org = await tx.organization.findFirst({ select: { translations: true } });
      if (!org) throw new AppError(404, 'not_found', 'Заклад не знайдено');
      const r = applyTranslationPatch(org.translations, code, body.organization, 'organization');
      if (r.changed) {
        await tx.organization.updateMany({ where: {}, data: { translations: r.next as object } });
        organization = 1;
      }
    }
    return { changed: doctors + floors + organization, doctors, floors, organization };
  }, SERIALIZABLE);
}

// ---- Export / import of the folder format (ADR 0011 decision 3, task 4.3c) ----

/** The export map of one language: `locales/<code>/*.json` as text (the browser zips it). */
export async function exportLanguage(db: Scoped, code: string): Promise<LocaleExport> {
  const row = await db.language.findFirst({
    where: { code },
    select: { code: true, name: true, strings: true },
  });
  const found = row ?? (code === FALLBACK_LANG ? { code, name: UK_NAME, strings: {} } : null);
  if (!found) throw langNotFound();
  return { code, name: found.name, files: buildLocaleFiles(code, found.name, found.strings) };
}

interface ImportInput {
  files: Record<string, string>;
  mode: ImportMode;
  name?: string | undefined;
  /** Commit: the counts the user confirmed in the preview. */
  expect?: { added: number; changed: number; cleared: number } | undefined;
}

type ImportIssue = { file: string; key?: string; reason: string };

/** Plans a parsed folder against the stored row (pure: parsing happens once per request). */
function planFor(
  parsed: ParsedFolder,
  input: ImportInput,
  row: { name: string; strings: unknown } | null,
) {
  const errors: ImportIssue[] = [...parsed.errors];
  const ignored: ImportIssue[] = [...parsed.ignored];
  const code = parsed.code;
  if (row && parsed.name !== null && parsed.name !== row.name) {
    ignored.push({ file: 'language.json', key: 'name', reason: 'name_kept' });
  }
  const name = row ? row.name : (parsed.name ?? input.name ?? (code === 'en' ? 'English' : null));
  let plan: ImportPlan | null = null;
  if (code !== null && errors.length === 0) {
    plan = planLocaleImport(code, row?.strings ?? {}, parsed.strings, input.mode);
    for (const e of plan.errors) errors.push({ file: '*', key: e.key, reason: e.reason });
  }
  return { code, name, errors, ignored, plan };
}

const emptyCounts = { added: 0, changed: 0, unchanged: 0, cleared: 0 };

/** Writes nothing. Counts are recomputed here: the client's picture is never trusted. */
export async function previewImport(db: Scoped, input: ImportInput): Promise<LocaleImportPreview> {
  const parsed = parseLocaleFolder(input.files);
  const row = parsed.code
    ? await db.language.findFirst({
        where: { code: parsed.code },
        select: { name: true, strings: true, builtin: true },
      })
    : null;
  const { code, name, errors, ignored, plan } = planFor(parsed, input, row);
  const exists = row !== null;
  const needsName = code !== null && !exists && name === null;
  if (code !== null && !exists && (await db.language.count()) >= MAX_PLAYER_LANGUAGES) {
    errors.push({ file: '*', reason: 'language_limit' });
  }
  if (needsName && errors.length === 0) errors.push({ file: 'language.json', reason: 'no_name' });
  return {
    code: code ?? '',
    name: name ?? null,
    exists,
    builtin: row?.builtin ?? (code !== null && isBuiltin(code)),
    mode: input.mode,
    ...(plan && errors.length === 0
      ? {
          added: plan.added,
          changed: plan.changed,
          unchanged: plan.unchanged,
          cleared: plan.cleared,
        }
      : emptyCounts),
    needsName,
    errors,
    ignored,
    ignoredTotal: parsed.ignoredTotal,
  };
}

/**
 * Commit: the files are parsed once, then planned against the stored row INSIDE one Serializable
 * transaction (a preview is only a picture). When the caller sends the counts it confirmed
 * (`expect`) and the recomputed counts differ (someone else wrote in between), nothing is written:
 * 409 `import_changed`, the dialog shows a fresh preview. Creates the language when it does not
 * exist (limit and uniqueness as POST).
 */
export async function commitImport(db: Scoped, input: ImportInput): Promise<LocaleImportCommit> {
  const parsed = parseLocaleFolder(input.files);
  if (parsed.code === null || parsed.errors.length > 0) {
    throw new AppError(400, 'invalid_import', 'Файли не пройшли перевірку', parsed.errors);
  }
  const code = parsed.code;
  try {
    return await db.$transaction(async (tx) => {
      const row = await tx.language.findFirst({
        where: { code },
        select: { name: true, strings: true },
      });
      const { errors, plan, name } = planFor(parsed, input, row);
      if (errors.length > 0 || !plan) {
        throw new AppError(400, 'invalid_import', 'Файли не пройшли перевірку', errors);
      }
      const want = input.expect;
      if (
        want &&
        (want.added !== plan.added ||
          want.changed !== plan.changed ||
          want.cleared !== plan.cleared)
      ) {
        throw new AppError(
          409,
          'import_changed',
          'Мова змінилася після перевірки: перевірте імпорт ще раз',
        );
      }
      let created = false;
      if (!row) {
        if (name === null) {
          throw new AppError(400, 'invalid_import', 'Вкажіть назву мови', [
            { file: 'language.json', reason: 'no_name' },
          ]);
        }
        if ((await tx.language.count()) >= MAX_PLAYER_LANGUAGES) {
          throw new AppError(409, 'language_limit', 'Досягнуто ліміт кількості мов');
        }
        await tx.language.create({
          data: {
            organizationId: '', // set by the tenant extension
            code,
            name,
            strings: plan.next,
            enabled: true,
            builtin: isBuiltin(code),
          },
        });
        created = true;
      } else if (plan.added + plan.changed + plan.cleared > 0) {
        const { count } = await tx.language.updateMany({
          where: { code },
          data: { strings: plan.next },
        });
        if (count === 0) throw langNotFound();
      }
      return {
        code,
        created,
        added: plan.added,
        changed: plan.changed,
        unchanged: plan.unchanged,
        cleared: plan.cleared,
      };
    }, SERIALIZABLE);
  } catch (e) {
    if (isUniqueViolation(e)) {
      throw new AppError(409, 'write_conflict', 'Дані змінилися, повторіть спробу');
    }
    throw e;
  }
}
