// Money of the partners (ADR 0050): whole kopiykas and a percentage in hundredths of a percent, so
// nothing is ever a float. The database recomputes the amount in a CHECK with the same formula; the
// superadmin shows a preview with this very function.

/** The largest base of one accrual: 20 000 000.00 UAH. Keeps base * rate far below 2^53. */
export const BASE_MAX_KOP = 2_000_000_000;
/** 100.00 %. */
export const RATE_MAX_BP = 10_000;

/**
 * amount = floor((base * rateBp + 5000) / 10000): the nearest whole kopiyka, a half rounds UP.
 * The inputs are validated here too, so a caller that skipped its schema still cannot get a wrong sum.
 */
export function accrualAmountKop(baseKop: number, rateBp: number): number {
  if (!Number.isSafeInteger(baseKop) || baseKop < 1 || baseKop > BASE_MAX_KOP) {
    throw new RangeError('The base must be a whole number of kopiykas from 1 to 2 000 000 000');
  }
  if (!Number.isSafeInteger(rateBp) || rateBp < 0 || rateBp > RATE_MAX_BP) {
    throw new RangeError('The rate must be a whole number of basis points from 0 to 10000');
  }
  return Math.floor((baseKop * rateBp + 5000) / 10_000);
}

/** "12.5" for 1250: the percentage without trailing zeros (for the journal and the UI strings). */
export const rateText = (rateBp: number): string => (rateBp / 100).toFixed(2).replace(/\.?0+$/, '');
