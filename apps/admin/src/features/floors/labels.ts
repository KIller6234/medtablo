import { ApiError } from '../../api/errors.js';
import { t, tf, type MessageKey } from '../../i18n/uk.js';

/** Ukrainian plural form: 1 / 2-4 / 5+ (11-14 are "many"). */
function pick(n: number, one: MessageKey, few: MessageKey, many: MessageKey): string {
  const m10 = n % 10;
  const m100 = n % 100;
  const key =
    m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
  return tf(key, { n });
}

export const doctorsText = (n: number) =>
  pick(n, 'floors.doctorsOne', 'floors.doctorsFew', 'floors.doctorsMany');
export const screensText = (n: number) =>
  pick(n, 'floors.screensOne', 'floors.screensFew', 'floors.screensMany');

const count = (v: unknown): number => (typeof v === 'number' && v > 0 ? Math.floor(v) : 0);

/** "Не можна видалити: 12 лікарів і 2 екрани. Спершу перенесіть їх на інший поверх." */
export function inUseText(doctors: number, screens: number): string {
  const parts = [
    count(doctors) ? doctorsText(count(doctors)) : '',
    count(screens) ? screensText(count(screens)) : '',
  ].filter(Boolean);
  if (parts.length === 0) return t('floors.inUseGeneric');
  return tf('floors.inUse', { used: parts.join(` ${t('floors.and')} `) });
}

export function inUseMessage(e: ApiError): string {
  const d = (e.details ?? {}) as { doctors?: unknown; screens?: unknown };
  return inUseText(count(d.doctors), count(d.screens));
}

const WHEN = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** "Востаннє змінив: olena, 10.12.2026, 10:30" (from the journal), or null when unknown. */
export function shelterChangedText(c: { by: string; at: string } | null): string | null {
  if (!c) return null;
  const at = new Date(c.at);
  if (Number.isNaN(at.getTime())) return null;
  return tf('floors.shelterChanged', { who: c.by, when: WHEN.format(at) });
}
