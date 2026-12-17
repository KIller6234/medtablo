// Display and input formats. Dates of accesses are Europe/Kyiv days (`YYYY-MM-DD`), money is kept
// in kopiykas.

export const formatDay = (day: string): string => day.split('-').reverse().join('.');

const dateTime = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv',
  dateStyle: 'short',
  timeStyle: 'short',
});
const clock = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv',
  hour: '2-digit',
  minute: '2-digit',
});
/** HH:MM in Kyiv time. */
export const formatClock = (iso: string): string => clock.format(new Date(iso));
export const formatInstant = (iso: string): string => dateTime.format(new Date(iso));

const money = new Intl.NumberFormat('uk-UA', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
export const formatMoney = (kop: number): string => `${money.format(kop / 100)} грн`;

/** Largest price the database column holds, in kopiykas. */
const MAX_KOP = 2_147_483_647;

/** "490", "490,50", "1 250.5" -> kopiykas; empty = 0; anything else = null. */
export function parseMoney(text: string): number | null {
  const clean = text.replace(/\s/g, '');
  if (!clean) return 0;
  const m = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(clean);
  if (!m) return null;
  const kop = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return kop <= MAX_KOP ? kop : null;
}

/** For limits and caps: a whole number from 0, otherwise null. */
export const parseCount = (text: string): number | null =>
  /^\d{1,6}$/.test(text.trim()) ? Number(text.trim()) : null;

/** The short address of a client; the server has the same rule and the list of reserved words. */
export const SLUG_RE = /^(?=.{3,63}$)[a-z0-9]+(-[a-z0-9]+)*$/;
