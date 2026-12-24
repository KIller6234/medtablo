import { t } from '../../i18n/uk.js';

/** An empty value: a dash for the eye, "not set" for a screen reader (a lone dash is read as nothing or as "dash"). */
export function Dash() {
  return (
    <>
      <span aria-hidden="true">{t('common.dash')}</span>
      <span className="sr-only">{t('culture.notSet')}</span>
    </>
  );
}

export const numOrNull = (v: string): number | null => (v.trim() === '' ? null : Number(v));

export const statusName = (s: string) => t(`culture.status.${s}` as 'culture.status.scheduled');

/** "2026-12-24" -> "24.12.2026" for the table of the cabinet. */
export const dayName = (iso: string) => iso.split('-').reverse().join('.');
