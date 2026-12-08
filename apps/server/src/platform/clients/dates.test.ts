import { describe, expect, it } from 'vitest';
import { addMonths, endOfKyivDay, isDay, kyivDay, nextDay, startOfKyivDay } from './dates.js';

describe('Europe/Kyiv days', () => {
  it.each([
    ['2026-12-08', '2026-12-07T22:00:00.000Z', '2026-12-08T21:59:59.999Z'],
    ['2027-07-01', '2027-06-30T21:00:00.000Z', '2027-07-01T20:59:59.999Z'],
    // The clocks move forward (28 March 2027) and back (31 October 2027).
    ['2027-03-28', '2027-03-27T22:00:00.000Z', '2027-03-28T20:59:59.999Z'],
    ['2027-10-31', '2027-10-30T21:00:00.000Z', '2027-10-31T21:59:59.999Z'],
  ])('%s starts and ends at Kyiv midnight', (day, start, end) => {
    expect(startOfKyivDay(day).toISOString()).toBe(start);
    expect(endOfKyivDay(day).toISOString()).toBe(end);
    expect(kyivDay(startOfKyivDay(day))).toBe(day);
    expect(kyivDay(endOfKyivDay(day))).toBe(day);
  });

  it('23:59 and 00:00 in Kyiv are different days', () => {
    expect(kyivDay(new Date('2026-12-08T21:59:00Z'))).toBe('2026-12-08');
    expect(kyivDay(new Date('2026-12-08T22:00:00Z'))).toBe('2026-12-09');
  });

  it.each([
    ['2027-01-31', 1, '2027-02-28'],
    ['2028-01-31', 1, '2028-02-29'],
    ['2027-02-28', 1, '2027-03-28'],
    ['2026-11-30', 3, '2027-02-28'],
    ['2026-12-15', 1, '2027-01-15'],
    ['2026-08-31', 6, '2027-02-28'],
    ['2028-02-29', 12, '2029-02-28'],
  ])('%s + %i months = %s (clamped to the month end)', (day, months, expected) => {
    expect(addMonths(day, months)).toBe(expected);
  });

  it('knows a real day from a wrong one', () => {
    expect(isDay('2027-02-28')).toBe(true);
    for (const bad of ['2027-02-29', '2027-13-01', '2027-1-1', '', '0000-00-00', '1999-12-31']) {
      expect([bad, isDay(bad)]).toEqual([bad, false]);
    }
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
  });
});
