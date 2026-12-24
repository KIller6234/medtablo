import { describe, expect, it } from 'vitest';
import {
  cultureEventInput,
  cultureEventPatch,
  cultureHolidayInput,
  cultureListQuery,
  cultureSettingsInput,
  cultureShowInput,
  cultureShowPatch,
  cultureVenueInput,
  cultureVenuePatch,
  CULTURE_SHOW_SCHEMA,
} from './schema.js';
import { CULTURE_LIMITS as L } from './limits.js';

const ok = (s: { safeParse(v: unknown): { success: boolean } }, v: unknown) =>
  s.safeParse(v).success;
const show = { eventId: 'e', venueId: 'v', date: '2026-12-24', startTime: '18:00' };

describe('venue', () => {
  it('needs a trimmed name, a capacity in range, only known keys', () => {
    expect(cultureVenueInput.parse({ name: '  Зал  ' }).name).toBe('Зал');
    expect(ok(cultureVenueInput, { name: '' })).toBe(false);
    expect(ok(cultureVenueInput, { name: 'x'.repeat(L.venueName + 1) })).toBe(false);
    expect(ok(cultureVenueInput, { name: 'Зал', capacity: 0 })).toBe(false);
    expect(ok(cultureVenueInput, { name: 'Зал', capacity: L.capacityMax + 1 })).toBe(false);
    expect(ok(cultureVenueInput, { name: 'Зал', capacity: null })).toBe(true);
    expect(ok(cultureVenueInput, { name: 'Зал', organizationId: 'x' })).toBe(false);
    expect(ok(cultureVenuePatch, {})).toBe(false);
    expect(ok(cultureVenuePatch, { capacity: 5 })).toBe(true);
  });
  it('control characters are refused', () => {
    expect(ok(cultureVenueInput, { name: 'a\u0000b' })).toBe(false);
  });
});

describe('event', () => {
  it('keeps the age limit as text up to its limit and a duration in range', () => {
    expect(cultureEventInput.parse({ title: 'Лісова пісня' })).toMatchObject({
      kind: '',
      ageLimit: '',
      description: '',
    });
    expect(ok(cultureEventInput, { title: 'x', ageLimit: '12+' })).toBe(true);
    expect(ok(cultureEventInput, { title: 'x', ageLimit: 'x'.repeat(L.ageLimit + 1) })).toBe(false);
    expect(ok(cultureEventInput, { title: 'x', durationMin: 0 })).toBe(false);
    expect(ok(cultureEventInput, { title: 'x', durationMin: L.durationMax + 1 })).toBe(false);
    expect(ok(cultureEventInput, { title: 'x', durationMin: 1.5 })).toBe(false);
    expect(ok(cultureEventInput, { title: 'x'.repeat(L.eventTitle + 1) })).toBe(false);
    expect(ok(cultureEventInput, { title: 'x', description: 'x'.repeat(L.description + 1) })).toBe(
      false,
    );
    expect(ok(cultureEventPatch, {})).toBe(false);
  });
  it('translations: known fields only, never uk, short', () => {
    const t = (translations: unknown) => ok(cultureEventInput, { title: 'x', translations });
    expect(t({ en: { title: 'Forest Song', kind: 'Play' } })).toBe(true);
    expect(t({ uk: { title: 'x' } })).toBe(false);
    expect(t({ en: { name: 'x' } })).toBe(false);
    expect(t({ en: { title: 'x'.repeat(L.eventTitle + 1) } })).toBe(false);
  });
});

describe('show', () => {
  it('fills defaults, accepts an empty end and orders the times', () => {
    expect(cultureShowInput.parse(show)).toMatchObject({
      endTime: '',
      status: 'scheduled',
      price: '',
      note: '',
    });
    expect(ok(cultureShowInput, { ...show, endTime: '19:00' })).toBe(true);
    expect(ok(cultureShowInput, { ...show, endTime: '18:00' })).toBe(false);
    expect(ok(cultureShowInput, { ...show, endTime: '17:00' })).toBe(false);
  });
  it('refuses a bad date, a bad time, an unknown status and unknown keys', () => {
    expect(ok(cultureShowInput, { ...show, date: '2026-02-30' })).toBe(false);
    expect(ok(cultureShowInput, { ...show, date: '24.12.2026' })).toBe(false);
    expect(ok(cultureShowInput, { ...show, startTime: '24:00' })).toBe(false);
    expect(ok(cultureShowInput, { ...show, status: 'gone' })).toBe(false);
    expect(ok(cultureShowInput, { ...show, branchId: 'x' })).toBe(false);
    for (const status of ['scheduled', 'sold_out', 'cancelled', 'moved', 'free_entry']) {
      expect(ok(cultureShowInput, { ...show, status })).toBe(true);
    }
  });
  it('long texts and own fields are limited', () => {
    expect(ok(cultureShowInput, { ...show, price: 'x'.repeat(L.price + 1) })).toBe(false);
    expect(ok(cultureShowInput, { ...show, note: 'x'.repeat(L.note + 1) })).toBe(false);
    expect(ok(cultureShowInput, { ...show, extra: { x_a: 'v', x_b: 5, x_c: null } })).toBe(true);
    expect(ok(cultureShowInput, { ...show, extra: { name: 'v' } })).toBe(false);
    const many = Object.fromEntries(
      Array.from({ length: L.extraKeys + 1 }, (_, i) => [`x_k${i}`, 'v']),
    );
    expect(ok(cultureShowInput, { ...show, extra: many })).toBe(false);
  });
  it('a patch changes some fields; two times are ordered, one time alone is left to the server', () => {
    expect(ok(cultureShowPatch, {})).toBe(false);
    expect(ok(cultureShowPatch, { status: 'cancelled' })).toBe(true);
    expect(ok(cultureShowPatch, { startTime: '19:00' })).toBe(true);
    expect(ok(cultureShowPatch, { startTime: '19:00', endTime: '18:00' })).toBe(false);
    expect(ok(cultureShowPatch, { startTime: '19:00', endTime: '' })).toBe(true);
  });
});

describe('holiday, settings, query, default schema', () => {
  it('a holiday is at most 400 days and ordered', () => {
    const h = { dateFrom: '2026-12-24', dateTo: '2026-12-25', title: 'Вихідний' };
    expect(ok(cultureHolidayInput, h)).toBe(true);
    expect(ok(cultureHolidayInput, { ...h, dateTo: '2026-12-23' })).toBe(false);
    expect(ok(cultureHolidayInput, { ...h, dateTo: '2028-01-30' })).toBe(false);
    expect(ok(cultureHolidayInput, { ...h, title: '' })).toBe(false);
  });
  it('the horizon is 1..7 whole days', () => {
    for (const n of [1, 3, 7]) expect(ok(cultureSettingsInput, { horizonDays: n })).toBe(true);
    for (const n of [0, 8, 2.5, -1])
      expect(ok(cultureSettingsInput, { horizonDays: n })).toBe(false);
    expect(ok(cultureSettingsInput, {})).toBe(false);
  });
  it('the list query takes ids and dates only', () => {
    expect(
      ok(cultureListQuery, { eventId: 'a', venueId: 'b', from: '2026-12-01', to: '2026-12-31' }),
    ).toBe(true);
    expect(ok(cultureListQuery, { from: 'soon' })).toBe(false);
    expect(ok(cultureListQuery, { x: 1 })).toBe(false);
  });
  it('the default show schema has the columns the template promises', () => {
    expect(CULTURE_SHOW_SCHEMA.fields.map((f) => f.key)).toEqual([
      'event',
      'venue',
      'date',
      'start',
      'end',
      'price',
      'status',
      'note',
      'kind',
      'age',
      'duration',
    ]);
    expect(CULTURE_SHOW_SCHEMA.fields.filter((f) => f.required).map((f) => f.key)).toEqual([
      'event',
      'venue',
      'date',
      'start',
    ]);
  });
});
