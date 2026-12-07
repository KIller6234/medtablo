import {
  DOCTOR_LIMITS,
  FLOOR_LIMITS,
  ORGANIZATION_LIMITS,
  UNSAFE_TEXT_RE,
  maxLengthOfString,
  stringValueProblem,
  type StringKey,
} from '@medtablo/shared';
import { lt, ltf } from './messages.js';
import { normText } from './drafts.js';

export type EntityKind = 'doctor' | 'floor' | 'organization';

/** Same limits as the server schemas (translated text follows the Ukrainian field's limit). */
export const FIELD_MAX: Record<EntityKind, Record<string, number>> = {
  doctor: { spec: DOCTOR_LIMITS.spec, name: DOCTOR_LIMITS.name, note: DOCTOR_LIMITS.note },
  floor: { name: FLOOR_LIMITS.name, shelter: FLOOR_LIMITS.shelter },
  organization: { name: ORGANIZATION_LIMITS.name, subtitle: ORGANIZATION_LIMITS.subtitle },
};

/** Why a string is refused, in words; the codes are the server's (`invalid_strings` details). */
export function stringReasonText(reason: string, key?: StringKey): string {
  switch (reason) {
    case 'too_long':
      return ltf('problem.tooLong', { max: key ? maxLengthOfString(key) : 500 });
    case 'unsafe':
      return lt('problem.unsafe');
    case 'placeholders':
      return lt('problem.placeholders');
    case 'locale':
      return lt('problem.locale');
    case 'unknown_key':
      return lt('problem.unknownKey');
    default:
      return lt('problem.generic');
  }
}

/** Same rules, same order as the server (`planStringsPatch`); blank is fine (removes the override). */
export function stringProblem(key: StringKey, raw: string): string | null {
  const v = normText(raw);
  if (v === '') return null;
  if (UNSAFE_TEXT_RE.test(v)) return stringReasonText('unsafe');
  if ([...v].length > maxLengthOfString(key)) return stringReasonText('too_long', key);
  const problem = stringValueProblem(key, v);
  return problem ? stringReasonText(problem) : null;
}

/** Entity fields: the server counts UTF-16 units there (zod `max`); shelter may hold line breaks. */
export function fieldProblem(kind: EntityKind, field: string, raw: string): string | null {
  const v = normText(raw);
  if (v === '') return null;
  const multiline = kind === 'floor' && field === 'shelter';
  if (UNSAFE_TEXT_RE.test(multiline ? v.replace(/\n/g, '') : v)) return lt('problem.unsafe');
  const max = FIELD_MAX[kind][field];
  if (max !== undefined && v.length > max) return ltf('problem.tooLong', { max });
  if (multiline && v.split('\n').length > FLOOR_LIMITS.shelterLines)
    return ltf('problem.lines', { max: FLOOR_LIMITS.shelterLines });
  return null;
}
