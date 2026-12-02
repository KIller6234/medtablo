import { doctorImportFieldsSchema, type DoctorImportFields } from '../schemas/doctor.js';
import type { ImportIssue, ImportRow } from '../schemas/doctor-import.js';
import { COLUMN_NAMES, DAY_SHORT, issue } from './messages.js';

export type ValidatedRow =
  { ok: true; value: DoctorImportFields } | { ok: false; issues: ImportIssue[] };

/**
 * Validates one import row with the same field rules as the doctor API (length, unsafe
 * characters, hours normalisation). Messages never echo cell contents.
 * Used by the server on every row, whatever the client claims.
 */
export function validateImportRow(r: ImportRow): ValidatedRow {
  const parsed = doctorImportFieldsSchema.safeParse({
    spec: r.spec,
    name: r.name,
    cabinet: r.cabinet,
    hours: r.hours,
    note: r.note,
  });
  if (parsed.success) return { ok: true, value: parsed.data };
  const issues: ImportIssue[] = [];
  const seen = new Set<string>();
  for (const e of parsed.error.issues) {
    const [key, idx] = e.path as [string, number | undefined];
    const dedupe = `${key}:${idx ?? ''}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    if (key === 'hours' && typeof idx === 'number') {
      issues.push(
        issue(
          'hours_invalid',
          r.row,
          `${DAY_SHORT[idx]}: години мають вигляд ГГ:ХХ–ГГ:ХХ, наприклад 08:00–14:00`,
          'hours',
        ),
      );
    } else if (key === 'spec' && r.spec.trim() === '') {
      issues.push(issue('spec_missing', r.row, `порожня колонка «${COLUMN_NAMES.spec}»`, 'spec'));
    } else if (key === 'name' && r.name.trim() === '') {
      issues.push(issue('name_missing', r.row, `порожня колонка «${COLUMN_NAMES.name}»`, 'name'));
    } else {
      const col = COLUMN_NAMES[key as keyof typeof COLUMN_NAMES] ?? key;
      issues.push(
        issue(
          'field_invalid',
          r.row,
          `недопустиме значення в колонці «${col}» (завелике або з керівними символами)`,
          key,
        ),
      );
    }
  }
  return { ok: false, issues };
}
