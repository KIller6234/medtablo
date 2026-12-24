import { describe, expect, it } from 'vitest';
import { kyivWallToMs } from './calendar.js';

describe('kyivWallToMs around the clock changes', () => {
  it('a time that does not exist (2027-03-28 03:30) reads with the winter offset', () => {
    expect(new Date(kyivWallToMs('2027-03-28', 3 * 60 + 30)).toISOString()).toBe(
      '2027-03-28T01:30:00.000Z',
    );
  });
  it('a time that exists twice (2026-10-25 03:30) is the first one (summer time)', () => {
    expect(new Date(kyivWallToMs('2026-10-25', 3 * 60 + 30)).toISOString()).toBe(
      '2026-10-25T00:30:00.000Z',
    );
  });
  it('ordinary days keep their offset', () => {
    expect(new Date(kyivWallToMs('2026-12-24', 12 * 60)).toISOString()).toBe(
      '2026-12-24T10:00:00.000Z',
    );
    expect(new Date(kyivWallToMs('2026-07-01', 12 * 60)).toISOString()).toBe(
      '2026-07-01T09:00:00.000Z',
    );
  });
});
