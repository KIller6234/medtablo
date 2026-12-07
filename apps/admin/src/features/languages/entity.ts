import type { DoctorRow, FloorRow, TranslationsView } from '../../api/languages.js';

export const DOCTOR_FIELDS = ['spec', 'name', 'note'] as const;
export type DoctorField = (typeof DOCTOR_FIELDS)[number];
export const FLOOR_FIELDS = ['name', 'shelter'] as const;
export type FloorField = (typeof FLOOR_FIELDS)[number];
export const ORG_FIELDS = ['name', 'subtitle'] as const;
export type OrgField = (typeof ORG_FIELDS)[number];

type Own = Partial<Record<string, string | undefined>>;

/** What the server holds after a patch: a blank value removes the field. */
export function mergeOwn(own: Own, patch: Own): Own {
  const next: Own = { ...own };
  for (const [field, value] of Object.entries(patch)) {
    if (field === 'id' || value === undefined) continue;
    if (value === '') delete next[field];
    else next[field] = value;
  }
  return next;
}

export function applySaved(
  view: TranslationsView,
  saved: {
    doctors?: readonly ({ id: string } & Own)[];
    floors?: readonly ({ id: string } & Own)[];
    organization?: Own;
  },
): TranslationsView {
  const merge = <R extends { id: string; own: Own }>(
    rows: readonly R[],
    patches: readonly ({ id: string } & Own)[] | undefined,
  ): R[] => {
    if (!patches?.length) return [...rows];
    const byId = new Map(patches.map((p) => [p.id, p]));
    return rows.map((r) => {
      const p = byId.get(r.id);
      return p ? { ...r, own: mergeOwn(r.own, p) } : r;
    });
  };
  return {
    doctors: merge<DoctorRow>(view.doctors, saved.doctors),
    floors: merge<FloorRow>(view.floors, saved.floors),
    organization: saved.organization
      ? { ...view.organization, own: mergeOwn(view.organization.own, saved.organization) }
      : view.organization,
  };
}

/** A Ukrainian field with text but no translation. */
export const missing = (
  base: Own & Record<string, string | undefined>,
  own: Own,
  fields: readonly string[],
) => fields.some((f) => (base[f] ?? '').trim() !== '' && (own[f] ?? '') === '');
