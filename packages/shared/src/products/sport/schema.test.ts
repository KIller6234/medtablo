import { describe, expect, it } from 'vitest';
import {
  sportChangeInput,
  sportHolidayInput,
  sportSectionInput,
  sportSectionPatch,
  sportSessionInput,
  sportSessionPatch,
  sportVenueInput,
  sportVenuePatch,
} from './schema.js';
import { SPORT_LIMITS } from './limits.js';

const session = { sectionId: 's', venueId: 'v', weekday: 1, startTime: '18:00', endTime: '19:30' };

describe('venue and section bodies', () => {
  it('trim, limit and refuse unknown keys and control characters', () => {
    expect(sportVenueInput.parse({ name: '  Басейн ' })).toMatchObject({ name: 'Басейн' });
    expect(sportVenueInput.safeParse({ name: '' }).success).toBe(false);
    expect(
      sportVenueInput.safeParse({ name: 'x'.repeat(SPORT_LIMITS.venueName + 1) }).success,
    ).toBe(false);
    expect(sportVenueInput.safeParse({ name: 'a\u0007' }).success).toBe(false);
    expect(sportVenueInput.safeParse({ name: 'a', organizationId: 'x' }).success).toBe(false);
    expect(sportVenuePatch.safeParse({}).success).toBe(false);
  });
  it('capacity is a whole number 1..10000 or null', () => {
    for (const ok of [1, 10_000, null])
      expect(sportVenueInput.safeParse({ name: 'a', capacity: ok }).success).toBe(true);
    for (const bad of [0, 10_001, 1.5, -1, '5'])
      expect(sportVenueInput.safeParse({ name: 'a', capacity: bad }).success).toBe(false);
  });
  it('an age range is 0..99 and from <= to; one end alone is fine', () => {
    expect(sportSectionInput.parse({ name: 'Плавання' })).toMatchObject({ level: '' });
    expect(sportSectionInput.safeParse({ name: 'a', ageMin: 6, ageMax: 9 }).success).toBe(true);
    expect(sportSectionInput.safeParse({ name: 'a', ageMin: 6 }).success).toBe(true);
    expect(sportSectionInput.safeParse({ name: 'a', ageMax: 0 }).success).toBe(true);
    expect(sportSectionInput.safeParse({ name: 'a', ageMin: 9, ageMax: 6 }).success).toBe(false);
    expect(sportSectionInput.safeParse({ name: 'a', ageMin: 100 }).success).toBe(false);
    expect(sportSectionInput.safeParse({ name: 'a', ageMin: -1 }).success).toBe(false);
    expect(sportSectionInput.safeParse({ name: 'a', level: 'x'.repeat(41) }).success).toBe(false);
    expect(sportSectionPatch.safeParse({ ageMin: 9, ageMax: 6 }).success).toBe(false);
    expect(sportSectionPatch.safeParse({ ageMin: null }).success).toBe(true);
  });
});

describe('a session', () => {
  it('has defaults, own times and start before end', () => {
    expect(sportSessionInput.parse(session)).toMatchObject({ week: 'all', coach: '', note: '' });
    for (const bad of [
      { startTime: '19:30', endTime: '19:30' },
      { startTime: '20:00', endTime: '19:00' },
      { startTime: '24:00' },
      { startTime: '9:00' },
      { endTime: '23:60' },
      { weekday: 0 },
      { weekday: 8 },
      { week: 'weekly' },
    ]) {
      expect(sportSessionInput.safeParse({ ...session, ...bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
    expect(
      sportSessionInput.safeParse({ ...session, startTime: '00:00', endTime: '23:59' }).success,
    ).toBe(true);
  });
  it('long texts and unknown keys are refused; own fields are x_ keys only', () => {
    expect(sportSessionInput.safeParse({ ...session, coach: 'к'.repeat(81) }).success).toBe(false);
    expect(sportSessionInput.safeParse({ ...session, note: 'н'.repeat(121) }).success).toBe(false);
    expect(sportSessionInput.safeParse({ ...session, id: 'x' }).success).toBe(false);
    expect(sportSessionInput.safeParse({ ...session, extra: { x_a: '1' } }).success).toBe(true);
    expect(sportSessionInput.safeParse({ ...session, extra: { a: '1' } }).success).toBe(false);
    expect(
      sportSessionInput.safeParse({ ...session, translations: { uk: { coach: 'a' } } }).success,
    ).toBe(false);
    expect(
      sportSessionInput.safeParse({ ...session, translations: { en: { coach: 'Coach' } } }).success,
    ).toBe(true);
    expect(
      sportSessionInput.safeParse({ ...session, translations: { en: { room: 'x' } } }).success,
    ).toBe(false);
  });
  it('a patch needs a field and keeps start before end when both are given', () => {
    expect(sportSessionPatch.safeParse({}).success).toBe(false);
    expect(sportSessionPatch.safeParse({ coach: 'Іваненко' }).success).toBe(true);
    expect(sportSessionPatch.safeParse({ startTime: '20:00', endTime: '19:00' }).success).toBe(
      false,
    );
  });
});

describe('a change', () => {
  const base = { sessionId: 's', date: '2026-12-23' };
  it('is a cancellation or has at least one override', () => {
    expect(sportChangeInput.safeParse({ ...base, cancelled: true }).success).toBe(true);
    expect(sportChangeInput.safeParse(base).success).toBe(false);
    expect(sportChangeInput.safeParse({ ...base, coach: 'Нова' }).success).toBe(true);
    expect(sportChangeInput.safeParse({ ...base, venueId: 'v2' }).success).toBe(true);
    expect(
      sportChangeInput.safeParse({ ...base, startTime: '10:00', endTime: '11:00' }).success,
    ).toBe(true);
  });
  it('times come in a pair and start before end; the date is a real day', () => {
    expect(sportChangeInput.safeParse({ ...base, startTime: '10:00' }).success).toBe(false);
    expect(
      sportChangeInput.safeParse({ ...base, startTime: '11:00', endTime: '10:00' }).success,
    ).toBe(false);
    expect(
      sportChangeInput.safeParse({ ...base, cancelled: true, date: '2026-02-30' }).success,
    ).toBe(false);
    expect(
      sportChangeInput.safeParse({ ...base, cancelled: true, date: '23.12.2026' }).success,
    ).toBe(false);
  });
});

describe('holidays', () => {
  it('end not before start, at most 400 days', () => {
    expect(
      sportHolidayInput.safeParse({
        dateFrom: '2026-12-24',
        dateTo: '2026-12-24',
        title: 'Змагання',
      }).success,
    ).toBe(true);
    expect(
      sportHolidayInput.safeParse({ dateFrom: '2026-12-25', dateTo: '2026-12-24', title: 'К' })
        .success,
    ).toBe(false);
    expect(
      sportHolidayInput.safeParse({ dateFrom: '2026-01-01', dateTo: '2027-12-31', title: 'К' })
        .success,
    ).toBe(false);
  });
});

import { demoSessions, DEMO_SECTIONS, DEMO_VENUES } from './demo.js';
import { playerSportSchema, sportTimetableOf } from './player.js';
import { sportDayEntries } from './derive.js';
import { sportText, SPORT_BOARD_KEYS, SPORT_BOARD_TEXT } from './i18n.js';

describe('demo club and board payload', () => {
  it('the demo is consistent with the bodies', () => {
    const venues = new Set<string>(DEMO_VENUES.map((v) => v.name));
    const sections = new Set<string>(DEMO_SECTIONS.map((s) => s.name));
    for (const s of demoSessions()) {
      expect(venues.has(s.venue) && sections.has(s.section)).toBe(true);
      expect(s.startTime < s.endTime).toBe(true);
    }
    for (const v of DEMO_VENUES) expect(sportVenueInput.safeParse(v).success).toBe(true);
    for (const s of DEMO_SECTIONS) expect(sportSectionInput.safeParse(s).success).toBe(true);
  });
  it('the compact block turns back into a timetable with changes by index', () => {
    const sp = playerSportSchema.parse({
      own: null,
      venues: [{ name: 'A' }, { name: 'B' }],
      sections: [{ name: 'S', a: 6 }],
      sessions: [{ k: 0, v: 0, d: 3, f: '10:00', e: '11:00' }],
      changes: [{ i: 0, date: '2026-12-23', v: 1 }],
      holidays: [],
    });
    const tt = sportTimetableOf(sp);
    expect(sportDayEntries(tt, '2026-12-23', '1')[0]).toMatchObject({
      status: 'changed',
      movedFrom: '0',
    });
    expect(
      playerSportSchema.safeParse({ ...sp, sessions: [{ k: -1, v: 0, d: 3, f: '1', e: '2' }] })
        .success,
    ).toBe(false);
  });
  it('both languages have every key and the Ukrainian fallback is used for others', () => {
    for (const k of SPORT_BOARD_KEYS) {
      expect(SPORT_BOARD_TEXT.uk[k]).not.toBe('');
      expect(SPORT_BOARD_TEXT.en[k]).not.toBe('');
    }
    expect(sportText('de', 'now')).toBe('Зараз');
    expect(sportText('en', 'startsIn', 5)).toBe('in 5 min');
    expect(sportText('uk', 'movedTo', 'Басейн')).toBe('у зал «Басейн»');
  });
});
