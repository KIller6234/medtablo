import {
  FLOOR_LIMITS,
  SHELTER_LINES_ERROR,
  UNSAFE_TEXT_ERROR,
  floorCreateSchema,
  type Floor,
  type FloorPatch,
} from '@medtablo/shared';
import { t, tf } from '../../i18n/uk.js';

/** What the editor holds while typing (all strings, validated on save). */
export interface FloorForm {
  number: string;
  name: string;
  shelter: string;
}

export const emptyForm = (): FloorForm => ({ number: '', name: '', shelter: '' });
export const formFromFloor = (f: Floor): FloorForm => ({
  number: String(f.number),
  name: f.name,
  shelter: f.shelter,
});

export type FieldKey = keyof FloorForm;
export type FieldErrors = Partial<Record<FieldKey, string>>;

export type ParsedForm =
  | { ok: true; create: ReturnType<typeof floorCreateSchema.parse>; patch: FloorPatch }
  | { ok: false; errors: FieldErrors };

const numberError = () =>
  tf('floors.errors.number', { min: FLOOR_LIMITS.floorMin, max: FLOOR_LIMITS.floorMax });

function messageFor(key: FieldKey, issue: string): string {
  if (issue === UNSAFE_TEXT_ERROR) return t('floors.errors.unsafe');
  if (key === 'number') return numberError();
  if (key === 'name') return tf('floors.errors.name', { max: FLOOR_LIMITS.name });
  if (issue === SHELTER_LINES_ERROR) {
    return tf('floors.errors.shelterLines', { max: FLOOR_LIMITS.shelterLines });
  }
  return tf('floors.errors.shelter', { max: FLOOR_LIMITS.shelter });
}

/** Validates with the same shared schema as the server; `patch` holds only the changed fields. */
export function parseForm(form: FloorForm, original?: Floor): ParsedForm {
  const raw = form.number.trim();
  const numberOk = /^-?\d{1,4}$/.test(raw);
  // A malformed number is reported together with the errors of the other fields.
  const r = floorCreateSchema.safeParse({ ...form, number: numberOk ? Number(raw) : 0 });
  if (!r.success || !numberOk) {
    const errors: FieldErrors = {};
    if (!numberOk) errors.number = numberError();
    if (r.success) return { ok: false, errors };
    for (const issue of r.error.issues) {
      const key = issue.path[0];
      if (key === 'number' || key === 'name' || key === 'shelter') {
        errors[key] ??= messageFor(key, issue.message);
      }
    }
    if (Object.keys(errors).length === 0) errors.number = t('floors.errors.generic');
    return { ok: false, errors };
  }
  const value = r.data;
  const patch: FloorPatch = {};
  if (original) {
    if (value.number !== original.number) patch.number = value.number;
    if (value.name !== original.name) patch.name = value.name;
    if (value.shelter !== original.shelter) patch.shelter = value.shelter;
  }
  return { ok: true, create: value, patch };
}
