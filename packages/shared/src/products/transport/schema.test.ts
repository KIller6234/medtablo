import { describe, expect, it } from 'vitest';
import {
  TRANSPORT_DEPARTURE_SCHEMA,
  TRANSPORT_LIMITS,
  transportChangeInput,
  transportDepartureInput,
  transportDeparturePatch,
  transportHolidayInput,
  transportRouteInput,
  transportRoutePatch,
  transportScreenBinding,
  transportSettingsInput,
  transportStopInput,
} from './schema.js';

const ok = { routeId: 'r', stopId: 's', time: '12:00', days: 31 };

describe('stop and route bodies', () => {
  it('trims, refuses an empty name and unknown fields', () => {
    expect(transportStopInput.parse({ name: '  Вокзал ' }).name).toBe('Вокзал');
    expect(transportStopInput.safeParse({ name: '  ' }).success).toBe(false);
    expect(transportStopInput.safeParse({ name: 'x', extra: 1 }).success).toBe(false);
    expect(transportStopInput.safeParse({ name: 'x', platforms: 0 }).success).toBe(false);
    expect(transportStopInput.safeParse({ name: 'x', platforms: 100 }).success).toBe(false);
    expect(transportStopInput.safeParse({ name: 'x'.repeat(61) }).success).toBe(false);
    expect(transportStopInput.safeParse({ name: 'x', platforms: 6 }).success).toBe(true);
  });

  it('a route has defaults, a patch does not', () => {
    expect(transportRouteInput.parse({ name: '101' })).toMatchObject({
      carrier: '',
      kind: 'bus',
      destination: '',
    });
    expect(transportRoutePatch.parse({ carrier: 'X' })).toEqual({ carrier: 'X' });
    expect(transportRoutePatch.safeParse({}).success).toBe(false);
    expect(transportRouteInput.safeParse({ name: '1', kind: 'ship' }).success).toBe(false);
    expect(transportRouteInput.safeParse({ name: '1', destination: 'x'.repeat(81) }).success).toBe(
      false,
    );
  });

  it('translations never carry the base language and only known fields', () => {
    expect(
      transportRouteInput.safeParse({ name: '1', translations: { uk: { name: 'x' } } }).success,
    ).toBe(false);
    expect(
      transportRouteInput.safeParse({ name: '1', translations: { en: { name: 'x' } } }).success,
    ).toBe(true);
    expect(
      transportRouteInput.safeParse({ name: '1', translations: { en: { bogus: 'x' } } }).success,
    ).toBe(false);
  });
});

describe('departure body', () => {
  it('needs the weekdays or one date, never both and never none', () => {
    expect(transportDepartureInput.safeParse(ok).success).toBe(true);
    expect(transportDepartureInput.safeParse({ ...ok, days: 0, date: '2026-12-24' }).success).toBe(
      true,
    );
    expect(transportDepartureInput.safeParse({ ...ok, days: 0 }).success).toBe(false);
    expect(transportDepartureInput.safeParse({ ...ok, date: '2026-12-24' }).success).toBe(false);
    expect(transportDepartureInput.safeParse({ ...ok, days: 128 }).success).toBe(false);
  });

  it('a delay goes with the status delayed and with nothing else', () => {
    expect(
      transportDepartureInput.safeParse({ ...ok, status: 'delayed', delayMin: 15 }).success,
    ).toBe(true);
    expect(transportDepartureInput.safeParse({ ...ok, status: 'delayed' }).success).toBe(false);
    expect(transportDepartureInput.safeParse({ ...ok, delayMin: 5 }).success).toBe(false);
    expect(
      transportDepartureInput.safeParse({ ...ok, status: 'delayed', delayMin: 0 }).success,
    ).toBe(false);
    expect(
      transportDepartureInput.safeParse({ ...ok, status: 'delayed', delayMin: 1441 }).success,
    ).toBe(false);
    expect(transportDepartureInput.safeParse({ ...ok, status: 'cancelled' }).success).toBe(true);
  });

  it('times are HH:MM, the arrival may be empty, texts are bounded, the year is real', () => {
    for (const time of ['9:00', '24:00', '12:60', '']) {
      expect(transportDepartureInput.safeParse({ ...ok, time }).success, time).toBe(false);
    }
    expect(transportDepartureInput.parse({ ...ok, arrive: '' }).arrive).toBe('');
    expect(transportDepartureInput.safeParse({ ...ok, arrive: '25:00' }).success).toBe(false);
    expect(transportDepartureInput.safeParse({ ...ok, platform: 'x'.repeat(21) }).success).toBe(
      false,
    );
    expect(transportDepartureInput.safeParse({ ...ok, note: 'x'.repeat(121) }).success).toBe(false);
    for (const date of ['1899-12-31', '2101-01-01', '2026-02-30']) {
      expect(transportDepartureInput.safeParse({ ...ok, days: 0, date }).success, date).toBe(false);
    }
    expect(transportDepartureInput.safeParse({ ...ok, bogus: 1 }).success).toBe(false);
    expect(transportDepartureInput.safeParse({ ...ok, platform: 'a\u0000b' }).success).toBe(false);
  });

  it('a patch has no defaults and needs a field', () => {
    expect(transportDeparturePatch.parse({ platform: '3' })).toEqual({ platform: '3' });
    expect(transportDeparturePatch.safeParse({}).success).toBe(false);
  });

  it('own fields are x_ keys, at most ten', () => {
    expect(transportDepartureInput.safeParse({ ...ok, extra: { x_a: 'v' } }).success).toBe(true);
    expect(transportDepartureInput.safeParse({ ...ok, extra: { a: 'v' } }).success).toBe(false);
    const eleven = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`x_${i}`, 'v']));
    expect(transportDepartureInput.safeParse({ ...ok, extra: eleven }).success).toBe(false);
  });
});

describe('change body', () => {
  const base = { departureId: 'd', date: '2026-12-24' };
  it('must change something', () => {
    expect(transportChangeInput.safeParse(base).success).toBe(false);
    for (const over of [
      { status: 'cancelled' },
      { status: 'boarding' },
      { status: 'delayed', delayMin: 20 },
      { platform: '3' },
      { time: '12:45' },
      { note: 'x' },
    ]) {
      expect(
        transportChangeInput.safeParse({ ...base, ...over }).success,
        JSON.stringify(over),
      ).toBe(true);
    }
  });
  it('a delay needs the status delayed and the status needs a delay', () => {
    expect(transportChangeInput.safeParse({ ...base, status: 'delayed' }).success).toBe(false);
    expect(
      transportChangeInput.safeParse({ ...base, status: 'cancelled', delayMin: 5 }).success,
    ).toBe(false);
    expect(transportChangeInput.safeParse({ ...base, platform: '2', delayMin: 5 }).success).toBe(
      false,
    );
  });
  it('the date is a real day of 1900-2100', () => {
    expect(
      transportChangeInput.safeParse({ ...base, date: '2101-01-01', status: 'cancelled' }).success,
    ).toBe(false);
  });
});

describe('holiday, settings, binding', () => {
  it('a holiday is ordered and at most 400 days', () => {
    expect(
      transportHolidayInput.safeParse({
        dateFrom: '2026-12-24',
        dateTo: '2026-12-25',
        title: 'Свято',
      }).success,
    ).toBe(true);
    expect(
      transportHolidayInput.safeParse({ dateFrom: '2026-12-25', dateTo: '2026-12-24', title: 'x' })
        .success,
    ).toBe(false);
    expect(
      transportHolidayInput.safeParse({ dateFrom: '2026-01-01', dateTo: '2027-03-01', title: 'x' })
        .success,
    ).toBe(false);
    expect(
      transportHolidayInput.safeParse({ dateFrom: '1800-01-01', dateTo: '1800-01-02', title: 'x' })
        .success,
    ).toBe(false);
  });

  it('settings are in range', () => {
    const s = { pageSize: 10, soonMin: 10, horizonHours: 6, groupBy: 'time' };
    expect(transportSettingsInput.safeParse(s).success).toBe(true);
    for (const bad of [
      { pageSize: 4 },
      { pageSize: 31 },
      { soonMin: 0 },
      { soonMin: 61 },
      { horizonHours: 0 },
      { horizonHours: 25 },
      { groupBy: 'route' },
    ]) {
      expect(transportSettingsInput.safeParse({ ...s, ...bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });

  it('a screen is bound to a stop or to all stops', () => {
    expect(
      transportScreenBinding.safeParse({ template: 'transport', transportStopId: null }).success,
    ).toBe(true);
    expect(
      transportScreenBinding.safeParse({ template: 'transport', transportStopId: 'x' }).success,
    ).toBe(true);
    expect(
      transportScreenBinding.safeParse({ template: 'bogus', transportStopId: null }).success,
    ).toBe(false);
  });
});

describe('the default field schema', () => {
  it('has the columns of the template, two required and the rest optional', () => {
    const keys = TRANSPORT_DEPARTURE_SCHEMA.fields.map((f) => f.key);
    expect(keys).toEqual([
      'route',
      'stop',
      'platform',
      'days',
      'date',
      'time',
      'arrival',
      'status',
      'delay',
      'note',
      'carrier',
      'kind',
      'destination',
    ]);
    expect(TRANSPORT_DEPARTURE_SCHEMA.fields.filter((f) => f.required).map((f) => f.key)).toEqual([
      'route',
      'stop',
      'time',
    ]);
    expect(TRANSPORT_LIMITS.importRows).toBe(10_000);
  });
});
