// Extra boundaries of the status schedule: both clock changes, grace 0/1, closing, ordering.
import { describe, expect, it } from 'vitest';
import { endOfKyivDay, startOfKyivDay } from '../clients/dates.js';
import {
  dueStatus,
  nextTransition,
  suspensionAt,
  type ScheduleOptions,
  type ScheduleRow,
} from './transitions.js';

const row = (status: ScheduleRow['status'], endsOn: string): ScheduleRow => ({
  status,
  endsAt: endOfKyivDay(endsOn),
});
const first = (day: string) => startOfKyivDay(day).getTime();
const o = (graceDays: number, autoCloseAfterDays: number | null = null): ScheduleOptions => ({
  graceDays,
  autoCloseAfterDays,
});

describe('clock changes (2026-10-25 back, 2027-03-28 forward)', () => {
  it('the 25-hour day 2026-10-25 is one full grace day', () => {
    const r = row('past_due', '2026-10-24');
    const boundary = first('2026-10-26');
    expect(boundary - first('2026-10-25')).toBe(25 * 3_600_000);
    expect(dueStatus(r, boundary - 1, o(1))).toBeNull();
    expect(dueStatus(r, boundary, o(1))).toBe('suspended');
  });

  it('access ending ON the 25-hour day lasts until its real last instant', () => {
    const r = row('active', '2026-10-25');
    expect(dueStatus(r, first('2026-10-26') - 1, o(7))).toBeNull();
    expect(dueStatus(r, first('2026-10-26'), o(7))).toBe('past_due');
  });

  it('the 23-hour day 2027-03-28 does not shorten or lengthen the grace', () => {
    const r = row('past_due', '2027-03-27');
    const boundary = first('2027-03-29');
    expect(boundary - first('2027-03-28')).toBe(23 * 3_600_000);
    expect(dueStatus(r, boundary - 1, o(1))).toBeNull();
    expect(dueStatus(r, boundary, o(1))).toBe('suspended');
    expect(suspensionAt(r.endsAt!, 1).getTime()).toBe(boundary);
  });

  it('access ending on 2027-03-28 becomes past_due at 2027-03-29 00:00 Kyiv', () => {
    expect(dueStatus(row('trial', '2027-03-28'), first('2027-03-29') - 1, o(7))).toBeNull();
    expect(dueStatus(row('trial', '2027-03-28'), first('2027-03-29'), o(7))).toBe('past_due');
  });
});

describe('grace length', () => {
  it('grace 0: suspended on the same instant it lapses', () => {
    const r = row('active', '2027-01-10');
    expect(dueStatus(r, first('2027-01-11'), o(0))).toBe('suspended');
    expect(suspensionAt(r.endsAt!, 0).getTime()).toBe(first('2027-01-11'));
  });

  it('grace 1 and a long grace follow whole Kyiv days', () => {
    const r = row('past_due', '2027-01-10');
    expect(dueStatus(r, first('2027-01-12') - 1, o(1))).toBeNull();
    expect(dueStatus(r, first('2027-01-12'), o(1))).toBe('suspended');
    expect(dueStatus(r, first('2027-04-11') - 1, o(90))).toBeNull();
    expect(dueStatus(r, first('2027-04-11'), o(90))).toBe('suspended');
  });

  it('a leap day counts (2028-02-29)', () => {
    const r = row('past_due', '2028-02-27');
    expect(dueStatus(r, first('2028-03-01') - 1, o(2))).toBeNull();
    expect(dueStatus(r, first('2028-03-01'), o(2))).toBe('suspended');
  });
});

describe('closing and ordering', () => {
  it('past_due jumps to closed when everything is overdue, in one step', () => {
    expect(dueStatus(row('past_due', '2027-01-10'), first('2028-01-01'), o(7, 30))).toBe('closed');
  });

  it('never goes backwards: a manually suspended row is not made past_due', () => {
    expect(dueStatus(row('suspended', '2027-01-10'), first('2027-01-11'), o(7))).toBeNull();
  });

  it('closed stays closed whatever the configuration', () => {
    expect(dueStatus(row('closed', '2020-01-01'), first('2099-01-01'), o(0, 0))).toBeNull();
    expect(nextTransition(row('closed', '2020-01-01'), 0, o(0, 0))).toBeNull();
  });

  it('autoClose 0 closes right when the access lapses (past the grace)', () => {
    expect(dueStatus(row('active', '2027-01-10'), first('2027-01-11'), o(7, 0))).toBe('closed');
  });

  it('nextTransition skips a step already passed and is null after the last', () => {
    const r = row('trial', '2027-01-10');
    expect(nextTransition(r, first('2027-01-11'), o(7))?.to).toBe('suspended');
    expect(nextTransition(r, first('2027-01-18'), o(7))).toBeNull();
    expect(nextTransition(r, first('2027-01-18'), o(7, 30))?.to).toBe('closed');
  });

  it('a row without end date never moves, even with the clock far ahead', () => {
    expect(
      dueStatus({ status: 'trial', endsAt: null }, Number.MAX_SAFE_INTEGER, o(0, 0)),
    ).toBeNull();
  });
});
