// The public side of the API key (ADR 0043): who may be answered and with what. Only an explicit
// allow-list of fields leaves the server (publicScheduleSchema): no ids, no queue, no alerts.
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  API_KEY_RE,
  DOCTOR_LIMITS,
  FALLBACK_LANG,
  translationsFor,
  type PublicSchedule,
} from '@medtablo/shared';
import type { PrismaClient } from '../db.js';
import { CLIENT_PRODUCT, type Entitlements } from '../platform/entitlements/index.js';
import { FIRST_BRANCH_ORDER } from '../switcher/active-branch.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { asHours } from '../widget/service.js';
import { findActiveKeyByHash, stampUse, type ApiKeyRow } from './unscoped.js';

const LAST_USED_MS = 5 * 60_000;

export const sha256 = (key: string): string => createHash('sha256').update(key).digest('hex');

/** Constant-time equality of two hex digests of the same length. */
const sameDigest = (a: string, b: string): boolean => {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
};

export interface PublicApiDeps {
  db: PrismaClient;
  entitlements: Entitlements;
  clock: () => number;
}

export interface ApiAccess {
  /** Suspended: the last schedule, it may be out of date. */
  stale: boolean;
  /** Branches the access covers; empty = all. */
  covered: string[];
}

export function createPublicApi({ db, entitlements, clock }: PublicApiDeps) {
  /** The row of an active key, or null for anything else (malformed, unknown, revoked, rotated). */
  async function lookup(key: string): Promise<ApiKeyRow | null> {
    if (!API_KEY_RE.test(key)) return null;
    const hash = sha256(key);
    const row = await findActiveKeyByHash(db, hash);
    return row && sameDigest(row.keyHash, hash) ? row : null;
  }

  /** The widget rule (ADR 0040 section 8) with the option `api`: closed, not started, no access
   *  or the option off give nothing; suspended gives the schedule marked as stale. */
  async function access(row: ApiKeyRow): Promise<ApiAccess | null> {
    const org = row.organizationId;
    const read = await entitlements.check(org, CLIENT_PRODUCT, 'read');
    if (!read.ok) return null;
    const options = await entitlements.options(org, CLIENT_PRODUCT);
    if (!options?.includes('api')) return null;
    const { status } = await entitlements.state(org, CLIENT_PRODUCT);
    return {
      stale: status === 'suspended',
      covered: [...(await entitlements.branchIds(org, CLIENT_PRODUCT))],
    };
  }

  async function schedule(row: ApiKeyRow, allowed: ApiAccess): Promise<PublicSchedule> {
    const scoped = forOrganization(db, row.organizationId, NOOP_HOOKS);
    const [org, branches, doctors, languages] = await Promise.all([
      scoped.organization.findFirst({ select: { name: true, translations: true } }),
      scoped.branch.findMany({
        orderBy: FIRST_BRANCH_ORDER,
        select: { id: true, name: true },
      }),
      scoped.doctor.findMany({
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        take: DOCTOR_LIMITS.perOrganization,
        select: {
          floorId: true,
          branchId: true,
          spec: true,
          name: true,
          cabinet: true,
          hours: true,
          isOff: true,
          translations: true,
        },
      }),
      scoped.language.findMany({ select: { code: true, enabled: true } }),
    ]);
    // Only the floors the doctors stand on: nothing is cut by a row limit.
    const floorIds = [...new Set(doctors.flatMap((d) => (d.floorId ? [d.floorId] : [])))];
    const floors = floorIds.length
      ? await scoped.floor.findMany({
          where: { id: { in: floorIds } },
          select: { id: true, number: true, name: true, branchId: true, translations: true },
        })
      : [];
    // `en` is built in: offered unless its row switches it off.
    const langs = new Set(['en']);
    for (const l of languages) {
      if (l.code === FALLBACK_LANG) continue;
      if (l.enabled) langs.add(l.code);
      else langs.delete(l.code);
    }
    const offered = [...langs].sort();
    const covered =
      allowed.covered.length > 0
        ? branches.filter((b) => allowed.covered.includes(b.id))
        : branches;
    // An organization with no branch row at all (before the platform model) is one nameless branch.
    const shown: { id: string | null; name: string }[] =
      branches.length > 0 ? covered : [{ id: null, name: org?.name ?? '' }];
    const firstId = branches[0]?.id ?? null;
    const floorById = new Map(floors.map((f) => [f.id, f]));
    // A row without a branch belongs to the first one (ADR 0030).
    const branchOf = (own: string | null | undefined) => own ?? firstId;

    const result: PublicSchedule['branches'] = shown.map((b) => ({ name: b.name, floors: [] }));
    const slot = new Map<string | null, PublicSchedule['branches'][number]['floors']>();
    shown.forEach((b, i) => slot.set(b.id, result[i]!.floors));
    const groups = new Map<string, PublicSchedule['branches'][number]['floors'][number]>();
    const floorGroup = (branchId: string | null, floorId: string | null) => {
      const into = slot.get(branchId);
      if (!into) return null;
      const id = `${branchId}|${floorId}`;
      let g = groups.get(id);
      if (!g) {
        const f = floorId ? floorById.get(floorId) : undefined;
        g = {
          number: f?.number ?? null,
          name: f?.name ?? '',
          translations: pickNames(f?.translations, 'floor', offered),
          doctors: [],
        };
        groups.set(id, g);
        into.push(g);
      }
      return g;
    };
    for (const d of doctors) {
      const floor = d.floorId ? floorById.get(d.floorId) : undefined;
      const g = floorGroup(branchOf(d.branchId ?? floor?.branchId), d.floorId);
      if (!g) continue;
      const hours = asHours(d.hours);
      const off = d.isOff || hours.every((h) => h === '');
      g.doctors.push({
        spec: d.spec,
        name: d.name,
        cabinet: d.cabinet,
        hours: off ? hours.map(() => '') : hours,
        off,
        translations: doctorTexts(d.translations, offered),
      });
    }
    for (const b of result) b.floors.sort((x, y) => (x.number ?? 1e9) - (y.number ?? 1e9));
    const orgTr = org ? (translationsFor(org.translations, 'organization', offered) ?? {}) : {};
    return {
      organization: {
        name: org?.name ?? '',
        translations: Object.fromEntries(
          Object.entries(orgTr).flatMap(([lang, v]) => {
            const name = (v as { name?: string }).name;
            return name ? [[lang, name]] : [];
          }),
        ),
      },
      stale: allowed.stale,
      generatedAt: new Date(clock()).toISOString(),
      branches: result,
    };
  }

  /** `lastUsedAt`; a failure never fails the answer. */
  const touch = (row: ApiKeyRow): Promise<void> =>
    stampUse(db, row, new Date(clock()), LAST_USED_MS);

  return { lookup, access, schedule, touch };
}
export type PublicApi = ReturnType<typeof createPublicApi>;

function pickNames(
  raw: unknown,
  kind: 'floor',
  langs: readonly string[],
): Record<string, { name?: string }> {
  const tr = translationsFor(raw, kind, langs) ?? {};
  return Object.fromEntries(
    Object.entries(tr).flatMap(([lang, v]) => {
      const name = (v as { name?: string }).name;
      return name ? [[lang, { name }]] : [];
    }),
  );
}

/** Translated `spec` and `name` only: the note is free text and is never given out (ADR 0043). */
function doctorTexts(
  raw: unknown,
  langs: readonly string[],
): Record<string, { spec?: string; name?: string }> {
  const tr = translationsFor(raw, 'doctor', langs) ?? {};
  return Object.fromEntries(
    Object.entries(tr).flatMap(([lang, v]) => {
      const { spec, name } = v as { spec?: string; name?: string };
      return spec || name ? [[lang, { ...(spec ? { spec } : {}), ...(name ? { name } : {}) }]] : [];
    }),
  );
}
