// The automatic status schedule of an access (ДП-3): the pure rules, with Kyiv days.
import { describe, expect, it } from 'vitest';
import { endOfKyivDay } from '../clients/dates.js';
import { dueStatus, nextTransition, type ScheduleRow } from './transitions.js';

const row = (status: ScheduleRow['status'], endsOn: string | null): ScheduleRow => ({
  status,
  endsAt: endsOn === null ? null : endOfKyivDay(endsOn),
});
const at = (day: string, extra = 0) => endOfKyivDay(day).getTime() + 1 + extra;
const OPTS = { graceDays: 7, autoCloseAfterDays: null };

describe('dueStatus', () => {
  it.each(['trial', 'active'] as const)('%s becomes past_due exactly after the last day', (s) => {
    expect(dueStatus(row(s, '2027-01-10'), at('2027-01-10', -1), OPTS)).toBeNull();
    expect(dueStatus(row(s, '2027-01-10'), at('2027-01-10'), OPTS)).toBe('past_due');
  });

  it('past_due becomes suspended after 7 full days of grace (Kyiv days)', () => {
    const r = row('past_due', '2027-01-10');
    expect(dueStatus(r, at('2027-01-17', -1), OPTS)).toBeNull();
    expect(dueStatus(r, at('2027-01-17'), OPTS)).toBe('suspended');
  });

  it('jumps straight to suspended when the job was down for weeks', () => {
    expect(dueStatus(row('active', '2027-01-10'), at('2027-02-20'), OPTS)).toBe('suspended');
  });

  it('keeps the grace across the daylight saving change', () => {
    const r = row('past_due', '2027-03-25');
    expect(dueStatus(r, at('2027-04-01', -1), OPTS)).toBeNull();
    expect(dueStatus(r, at('2027-04-01'), OPTS)).toBe('suspended');
  });

  it('never closes by default, closes after the configured days', () => {
    expect(dueStatus(row('suspended', '2027-01-10'), at('2028-01-10'), OPTS)).toBeNull();
    const o = { graceDays: 7, autoCloseAfterDays: 30 };
    expect(dueStatus(row('suspended', '2027-01-10'), at('2027-02-09', -1), o)).toBeNull();
    expect(dueStatus(row('suspended', '2027-01-10'), at('2027-02-09'), o)).toBe('closed');
    expect(dueStatus(row('active', '2027-01-10'), at('2027-03-01'), o)).toBe('closed');
  });

  it('leaves closed, no-subscription and manual later statuses alone', () => {
    expect(dueStatus(row('closed', '2027-01-10'), at('2028-01-01'), OPTS)).toBeNull();
    expect(dueStatus(row('active', null), at('2099-01-01'), OPTS)).toBeNull();
    expect(dueStatus(row('suspended', '2999-01-10'), at('2027-01-01'), OPTS)).toBeNull();
  });
});

describe('nextTransition', () => {
  it('names the next step and when it happens', () => {
    const now = at('2027-01-05');
    expect(nextTransition(row('active', '2027-01-10'), now, OPTS)).toEqual({
      to: 'past_due',
      at: new Date(at('2027-01-10')),
    });
    expect(nextTransition(row('past_due', '2027-01-10'), now, OPTS)).toEqual({
      to: 'suspended',
      at: new Date(at('2027-01-17')),
    });
  });

  it('is null for closed, endless and the last automatic step', () => {
    const now = at('2027-01-05');
    expect(nextTransition(row('closed', '2027-01-10'), now, OPTS)).toBeNull();
    expect(nextTransition(row('active', null), now, OPTS)).toBeNull();
    expect(nextTransition(row('suspended', '2027-01-01'), now, OPTS)).toBeNull();
  });

  it('shows closing when it is configured', () => {
    const o = { graceDays: 7, autoCloseAfterDays: 30 };
    expect(nextTransition(row('suspended', '2027-01-10'), at('2027-01-20'), o)).toEqual({
      to: 'closed',
      at: new Date(at('2027-02-09')),
    });
  });
});
