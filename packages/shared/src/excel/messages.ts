import type { ImportIssue, ImportIssueCode } from '../schemas/doctor-import.js';

export const DAY_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт'] as const;

export const COLUMN_NAMES = {
  spec: 'Лікар',
  name: 'ПІБ',
  cabinet: '№ каб.',
  floor: 'Поверх',
  note: 'Примітка',
} as const;

/**
 * The ONE place that builds an issue: a row issue always reads "Рядок N: <message>", so callers
 * pass the bare message. Never put cell contents of unsafe fields into the message.
 */
export function issue(
  code: ImportIssueCode,
  row: number | null,
  message: string,
  field?: string,
): ImportIssue {
  const text = row === null ? message : `Рядок ${row}: ${message}`;
  return { row, code, message: text, ...(field ? { field } : {}) };
}
