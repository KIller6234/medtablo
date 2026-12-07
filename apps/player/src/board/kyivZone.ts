/**
 * Europe/Kyiv without the tz database: EET (UTC+2) in winter, EEST (UTC+3) from 01:00 UTC on the
 * last Sunday of March to 01:00 UTC on the last Sunday of October (EU rule, unchanged since 1996).
 * It is the fallback for an old Android WebView whose ICU does not know `Europe/Kyiv` (renamed
 * from `Europe/Kiev` in 2022) or has no zone data at all.
 */
function lastSunday1amUtc(year: number, month: number): number {
  const lastDay = new Date(Date.UTC(year, month + 1, 0));
  return Date.UTC(year, month, lastDay.getUTCDate() - lastDay.getUTCDay(), 1);
}

export function kyivOffsetMinutes(utcMs: number): number {
  const year = new Date(utcMs).getUTCFullYear();
  const dst = utcMs >= lastSunday1amUtc(year, 2) && utcMs < lastSunday1amUtc(year, 9);
  return dst ? 180 : 120;
}
