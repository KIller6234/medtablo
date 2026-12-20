// The public side of the widget (ADR 0040 sections 6-8): who may be answered and with what. Only an
// explicit allow-list of fields leaves the server (widgetDataSchema); no note, no ids, no shelters,
// no alerts, no queue.
import {
  DAYS_COUNT,
  DOCTOR_LIMITS,
  FALLBACK_LANG,
  HEX_COLOR_RE,
  localized,
  resolveStrings,
  translationsFor,
  type FieldTranslations,
  WIDGET_KEY_RE,
  type StringKey,
  type WidgetData,
  type WidgetQuery,
} from '@medtablo/shared';
import type { PrismaClient } from '../db.js';
import { CLIENT_PRODUCT, type Entitlements } from '../platform/entitlements/index.js';
import { kyivDay } from '../platform/clients/dates.js';
import type { Versions } from '../realtime/versions.js';
import { FIRST_BRANCH_ORDER } from '../switcher/active-branch.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { findActiveKey, type PublicKeyRow } from './unscoped.js';

export const WIDGET_CACHE_MS = 60_000;
export const WIDGET_CACHE_MAX = 500;
const KEY_CACHE_MAX = 1000;
const LAST_SEEN_MS = 10 * 60_000;
/** Stands for every floor number that does not exist (the query allows three digits). */
const NO_ZONE = 1000;

/** The interface strings the widget page draws; the language editor of the cabinet fills them too. */
const STRINGS: readonly StringKey[] = [
  'locale',
  'doctor',
  'name',
  'cab',
  'floorTitle',
  'day1',
  'day2',
  'day3',
  'day4',
  'day5',
  'none',
  'empty',
  'widgetTitle',
  'widgetUpdated',
  'widgetStale',
  'widgetSearch',
  'widgetNotFound',
];

/** Small LRU with a TTL per entry and an injected clock: a flood of parameters cannot grow memory. */
export class LruTtl<V> {
  private readonly map = new Map<string, { value: V; at: number }>();
  constructor(
    private readonly max: number,
    private readonly ttlMs: number,
    private readonly clock: () => number,
  ) {}
  get(key: string): { value: V } | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    this.map.delete(key);
    const age = this.clock() - hit.at;
    if (age < 0 || age >= this.ttlMs) return undefined;
    this.map.set(key, hit);
    return hit;
  }
  set(key: string, value: V): void {
    this.map.delete(key);
    while (this.map.size >= this.max) this.map.delete(this.map.keys().next().value!);
    this.map.set(key, { value, at: this.clock() });
  }
  delete(key: string): void {
    this.map.delete(key);
  }
  get size(): number {
    return this.map.size;
  }
}

export interface WidgetAccess {
  /** Suspended: the last schedule with a warning line. */
  stale: boolean;
  /** Branches to show; null = no filter. */
  branches: { ids: string[]; unassigned: boolean } | null;
}

export interface WidgetServiceDeps {
  db: PrismaClient;
  entitlements: Entitlements;
  versions: Versions;
  clock: () => number;
}

export const asHours = (v: unknown): string[] => {
  const a = Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : '')) : [];
  return Array.from({ length: DAYS_COUNT }, (_, i) => a[i] ?? '');
};

export function createWidgetService({ db, entitlements, versions, clock }: WidgetServiceDeps) {
  const keys = new LruTtl<PublicKeyRow | null>(KEY_CACHE_MAX, WIDGET_CACHE_MS, clock);
  const bodies = new LruTtl<{ version: number; data: WidgetData }>(
    WIDGET_CACHE_MAX,
    WIDGET_CACHE_MS,
    clock,
  );
  /** What a query of this key can name: anything else shares one cache entry. */
  const names = new LruTtl<{ version: number; zones: Set<number>; langs: Set<string> }>(
    KEY_CACHE_MAX,
    WIDGET_CACHE_MS,
    clock,
  );
  const seen = new Map<string, number>();
  /** Grows with every `forget`: a row read before it must not enter the cache. */
  let generation = 0;

  async function lookup(publicKey: string): Promise<PublicKeyRow | null> {
    if (!WIDGET_KEY_RE.test(publicKey)) return null;
    const hit = keys.get(publicKey);
    if (hit) return hit.value;
    const before = generation;
    const row = await findActiveKey(db, publicKey);
    if (before === generation) keys.set(publicKey, row);
    return row;
  }

  /**
   * The one rule of ADR 0040 section 8: trial, active, past_due and suspended with the option
   * `widget`; closed, not started, no access or option off give nothing.
   */
  async function access(key: PublicKeyRow): Promise<WidgetAccess | null> {
    const org = key.organizationId;
    const read = await entitlements.check(org, CLIENT_PRODUCT, 'read');
    if (!read.ok) return null;
    const options = await entitlements.options(org, CLIENT_PRODUCT);
    if (!options?.includes('widget')) return null;
    const { status } = await entitlements.state(org, CLIENT_PRODUCT);
    const stale = status === 'suspended';
    const covered = await entitlements.branchIds(org, CLIENT_PRODUCT);
    if (key.branchId && covered.length > 0 && !covered.includes(key.branchId)) return null;
    const ids = key.branchId ? [key.branchId] : [...covered];
    if (ids.length === 0) return { stale, branches: null };
    const first = await forOrganization(db, org, NOOP_HOOKS).branch.findFirst({
      orderBy: FIRST_BRANCH_ORDER,
      select: { id: true },
    });
    // A row without a branch belongs to the first one (ADR 0030).
    return { stale, branches: { ids, unassigned: first !== null && ids.includes(first.id) } };
  }

  async function build(
    organizationId: string,
    { zone, lang }: WidgetQuery,
    allowed: WidgetAccess,
  ): Promise<WidgetData> {
    const scoped = forOrganization(db, organizationId, NOOP_HOOKS);
    const row =
      lang === FALLBACK_LANG
        ? null
        : await scoped.language.findFirst({
            where: { code: lang },
            select: { enabled: true, strings: true },
          });
    // `en` is built in: usable without a row, off only when its row says so.
    const usable = row ? row.enabled : lang === 'en';
    const code = usable ? lang : FALLBACK_LANG;
    const b = allowed.branches;
    const [org, rows] = await Promise.all([
      scoped.organization.findFirst({
        select: { name: true, translations: true, brandColor: true },
      }),
      scoped.doctor.findMany({
        where: {
          ...(b
            ? {
                OR: [{ branchId: { in: b.ids } }, ...(b.unassigned ? [{ branchId: null }] : [])],
              }
            : {}),
          ...(zone === 'all' ? {} : { floor: { number: zone } }),
        },
        orderBy: [{ floor: { number: 'asc' } }, { sortOrder: 'asc' }, { id: 'asc' }],
        take: DOCTOR_LIMITS.perOrganization,
        select: {
          spec: true,
          name: true,
          cabinet: true,
          hours: true,
          isOff: true,
          translations: true,
          updatedAt: true,
          floor: { select: { number: true, name: true, translations: true } },
        },
      }),
    ]);
    const langs = code === FALLBACK_LANG ? [] : [code];
    const text = <F extends string>(
      raw: unknown,
      kind: 'doctor' | 'floor' | 'organization',
      field: F,
      base: string,
    ) =>
      localized(
        translationsFor(raw, kind, langs) as FieldTranslations<F> | undefined,
        code,
        field,
        base,
      ).text;

    const floors = new Map<number | null, WidgetData['floors'][number]>();
    let updated = 0;
    for (const d of rows) {
      const number = d.floor?.number ?? null;
      let floor = floors.get(number);
      if (!floor) {
        const name = d.floor ? text(d.floor.translations, 'floor', 'name', d.floor.name) : '';
        floor = { number, name, doctors: [] };
        floors.set(number, floor);
      }
      const hours = asHours(d.hours);
      const off = d.isOff || hours.every((h) => h === '');
      floor.doctors.push({
        spec: text(d.translations, 'doctor', 'spec', d.spec),
        name: text(d.translations, 'doctor', 'name', d.name),
        cabinet: d.cabinet,
        hours: off ? hours.map(() => '') : hours,
        off,
      });
      updated = Math.max(updated, d.updatedAt.getTime());
    }
    const all = resolveStrings(code, row?.strings);
    // Doctors without a floor come last (Postgres puts NULL last in ascending order).
    return {
      organization: org ? text(org.translations, 'organization', 'name', org.name) : '',
      // Only a strict #rrggbb ever leaves: the page makes a style value of it.
      ...(org?.brandColor && HEX_COLOR_RE.test(org.brandColor)
        ? { brandColor: org.brandColor }
        : {}),
      lang: code,
      updated: updated ? kyivDay(updated) : null,
      stale: allowed.stale,
      floors: [...floors.values()],
      strings: Object.fromEntries(STRINGS.map((k) => [k, all[k]])),
    };
  }

  async function normalize(
    key: PublicKeyRow,
    query: WidgetQuery,
    version: number,
  ): Promise<WidgetQuery> {
    let known = names.get(key.publicKey)?.value;
    if (!known || known.version !== version) {
      const scoped = forOrganization(db, key.organizationId, NOOP_HOOKS);
      const [floors, languages] = await Promise.all([
        scoped.floor.findMany({ select: { number: true } }),
        scoped.language.findMany({ select: { code: true, enabled: true } }),
      ]);
      const langs = new Set([FALLBACK_LANG, 'en']);
      for (const l of languages) {
        if (l.enabled) langs.add(l.code);
        else if (l.code !== FALLBACK_LANG) langs.delete(l.code);
      }
      known = { version, zones: new Set(floors.map((f) => f.number)), langs };
      names.set(key.publicKey, known);
    }
    return {
      ...query,
      zone: query.zone === 'all' || known.zones.has(query.zone) ? query.zone : NO_ZONE,
      lang: known.langs.has(query.lang) ? query.lang : FALLBACK_LANG,
    };
  }

  /** `spend` is called only when the body has to be built (the key limit counts those). */
  async function data(
    key: PublicKeyRow,
    query: WidgetQuery,
    allowed: WidgetAccess,
    spend: () => void,
  ): Promise<WidgetData> {
    const version = versions.get(key.organizationId); // BEFORE any query of the build
    const asked = await normalize(key, query, version);
    // The access is part of the key: a change of status or branches never meets an old body.
    const id = JSON.stringify([key.publicKey, asked.zone, asked.lang, allowed]);
    const hit = bodies.get(id);
    if (hit && hit.value.version === version) return hit.value.data;
    spend();
    const built = await build(key.organizationId, asked, allowed);
    bodies.set(id, { version, data: built });
    return built;
  }

  /** `lastSeenAt`, at most once per 10 minutes per key; a failure never fails the answer. */
  async function touch(key: PublicKeyRow): Promise<void> {
    const now = clock();
    const last = Math.max(seen.get(key.id) ?? 0, key.lastSeenAt?.getTime() ?? 0);
    if (now - last < LAST_SEEN_MS && now >= last) return;
    seen.set(key.id, now);
    if (seen.size > KEY_CACHE_MAX) seen.delete(seen.keys().next().value!);
    await forOrganization(db, key.organizationId, NOOP_HOOKS).widgetKey.updateMany({
      where: { id: key.id },
      data: { lastSeenAt: new Date(now) },
    });
  }

  return {
    lookup,
    access,
    data,
    touch,
    /** After a revoke or a change of a key: the next request reads it again. */
    forget: (publicKey: string) => {
      generation++;
      keys.delete(publicKey);
    },
  };
}
export type WidgetService = ReturnType<typeof createWidgetService>;
