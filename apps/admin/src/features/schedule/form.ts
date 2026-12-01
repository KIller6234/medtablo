import {
  DAYS_COUNT,
  DOCTOR_LIMITS,
  UNSAFE_TEXT_ERROR,
  doctorCreateSchema,
  type Doctor,
  type DoctorPatch,
} from '@medtablo/shared';
import { t, tf, type MessageKey } from '../../i18n/uk.js';
import { DAY_KEYS } from './labels.js';

/** What the row editor holds while typing (all strings, validated on save). */
export interface DoctorForm {
  floorId: string;
  spec: string;
  name: string;
  cabinet: string;
  hours: string[];
  note: string;
  isOff: boolean;
}

export const emptyForm = (floorId: string): DoctorForm => ({
  floorId,
  spec: '',
  name: '',
  cabinet: '',
  hours: Array<string>(DAYS_COUNT).fill(''),
  note: '',
  isOff: false,
});

export const formFromDoctor = (d: Doctor): DoctorForm => ({
  floorId: d.floorId ?? '',
  spec: d.spec,
  name: d.name,
  cabinet: d.cabinet,
  hours: [...d.hours],
  note: d.note,
  isOff: d.isOff,
});

export type TextField = 'spec' | 'name' | 'cabinet' | 'note';
/** `floorId`, a text field, or `hours.0`..`hours.4` (one message per invalid day). */
export type FieldKey = 'floorId' | TextField | `hours.${number}`;
export type FieldErrors = Partial<Record<FieldKey, string>>;

const TEXT_MESSAGE: Record<TextField, MessageKey> = {
  spec: 'schedule.errors.spec',
  name: 'schedule.errors.name',
  cabinet: 'schedule.errors.cabinet',
  note: 'schedule.errors.note',
};

function messageFor(key: string, index: number | undefined, issueMessage: string): string | null {
  if (key === 'floorId') return t('schedule.errors.floorId');
  if (key === 'hours') {
    return tf('schedule.errors.hoursDay', { day: t(DAY_KEYS[index ?? 0] ?? DAY_KEYS[0]!) });
  }
  if (key in TEXT_MESSAGE) {
    return issueMessage === UNSAFE_TEXT_ERROR
      ? t('schedule.errors.unsafe')
      : tf(TEXT_MESSAGE[key as TextField], { max: DOCTOR_LIMITS[key as TextField] });
  }
  return null;
}

export type ParsedForm =
  | { ok: true; create: ReturnType<typeof doctorCreateSchema.parse>; patch: DoctorPatch }
  | { ok: false; errors: FieldErrors };

/** Validates with the same shared schema as the server; `patch` holds only the changed fields. */
export function parseForm(form: DoctorForm, original?: Doctor): ParsedForm {
  const r = doctorCreateSchema.safeParse(form);
  if (!r.success) {
    const errors: FieldErrors = {};
    for (const issue of r.error.issues) {
      const key = issue.path[0];
      const index = typeof issue.path[1] === 'number' ? issue.path[1] : undefined;
      const message = typeof key === 'string' ? messageFor(key, index, issue.message) : null;
      if (typeof key === 'string' && message) {
        const field = (key === 'hours' ? `hours.${index ?? 0}` : key) as FieldKey;
        errors[field] ??= message;
      }
    }
    if (Object.keys(errors).length === 0) errors.spec = t('schedule.errors.generic');
    return { ok: false, errors };
  }
  const value = r.data;
  const patch: DoctorPatch = {};
  if (original) {
    if (value.floorId !== original.floorId) patch.floorId = value.floorId;
    if (value.spec !== original.spec) patch.spec = value.spec;
    if (value.name !== original.name) patch.name = value.name;
    if (value.cabinet !== original.cabinet) patch.cabinet = value.cabinet;
    if (value.note !== original.note) patch.note = value.note;
    if (value.isOff !== original.isOff) patch.isOff = value.isOff;
    if (value.hours.join('|') !== original.hours.join('|')) patch.hours = value.hours;
  }
  return { ok: true, create: value, patch };
}
