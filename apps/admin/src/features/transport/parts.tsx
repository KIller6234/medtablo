import { daysText } from '@medtablo/shared';
import { t } from '../../i18n/uk.js';

/** An empty value: a dash for the eye, "not set" for a screen reader (a lone dash is read as nothing or as "dash"). */
export function Dash() {
  return (
    <>
      <span aria-hidden="true">{t('common.dash')}</span>
      <span className="sr-only">{t('transport.notSet')}</span>
    </>
  );
}

export const numOrNull = (v: string): number | null => (v.trim() === '' ? null : Number(v));

export const statusName = (s: string) => t(`transport.status.${s}` as 'transport.status.scheduled');
export const kindName = (k: string) => t(`transport.kind.${k}` as 'transport.kind.bus');

/** "2026-12-24" -> "24.12.2026" for the table of the cabinet. */
export const dayName = (iso: string) => iso.split('-').reverse().join('.');

/** The days of a departure: "Пн–Пт" or the one date. */
export const whenText = (d: { days: number; date: string | null }) =>
  d.date !== null ? dayName(d.date) : daysText(d.days, 'uk');

export const todayKyiv = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
