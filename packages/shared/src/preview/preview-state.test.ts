import { describe, expect, it } from 'vitest';
import { playerStateSchema } from '../schemas/player-state.js';
import { playerCultureSchema } from '../products/culture/player.js';
import { playerEduSchema } from '../products/education/player.js';
import { playerSportSchema } from '../products/sport/player.js';
import { playerTransportSchema } from '../products/transport/player.js';
import { kyivMoment } from '../products/common/calendar.js';
import { buildPreviewState } from './preview-state.js';
import { isPreviewTemplate, PREVIEW_TEMPLATES, type PreviewTemplate } from './templates.js';

// A Wednesday, 10:30 in Kyiv (winter time).
const NOW = Date.parse('2026-12-23T08:30:00Z');

describe('buildPreviewState', () => {
  it.each(PREVIEW_TEMPLATES)(
    '%s: a state the player schema accepts, built from demo data only',
    (tpl) => {
      const state = buildPreviewState(tpl, NOW);
      expect(playerStateSchema.safeParse(state).success).toBe(true);
      expect(state.serverTime).toBe(new Date(NOW).toISOString());
      expect(state.floor).toBeNull();
      expect(state.alert).toBeUndefined();
      expect(state.queue).toBeUndefined();
      expect(state.closed).toBeUndefined();
      expect(state.ticker).toBeUndefined();
      expect(state.embed).toBeUndefined();
      expect(state.organization.logoUrl).toBeNull();
      const text = JSON.stringify(state);
      for (const field of ['organizationId', 'branchId', 'token', 'screenId', 'password']) {
        expect(text).not.toContain(field);
      }
    },
  );

  it('is deterministic: the same instant gives the same state', () => {
    for (const tpl of PREVIEW_TEMPLATES) {
      expect(buildPreviewState(tpl, NOW)).toEqual(buildPreviewState(tpl, NOW));
    }
  });

  it('medical: the 13 doctors of the prototype on three floors, with English translations', () => {
    const state = buildPreviewState('medical', NOW);
    expect(state.doctors).toHaveLength(13);
    expect(new Set(state.doctors.map((d) => d.floorNumber))).toEqual(new Set([1, 2, 3]));
    expect(new Set(state.doctors.map((d) => d.id)).size).toBe(13);
    expect(state.doctors[0]?.name).toBe('Уварова Оксана Олексіївна');
    expect(state.doctors[0]?.tr?.['en']?.name).toBe('Uvarova Oksana Oleksiivna');
    expect(state.doctors.every((d) => d.hours.length === 5)).toBe(true);
    for (const k of ['edu', 'sport', 'culture', 'transport'] as const) {
      expect(state[k]).toBeUndefined();
    }
  });

  it('a sector state carries only its own block and no doctors', () => {
    const blocks = {
      education: 'edu',
      sport: 'sport',
      culture: 'culture',
      transport: 'transport',
    } as const;
    for (const tpl of Object.keys(blocks) as (keyof typeof blocks)[]) {
      const state = buildPreviewState(tpl, NOW);
      expect(state.doctors).toEqual([]);
      for (const [other, key] of Object.entries(blocks)) {
        expect(state[key] === undefined).toBe(other !== tpl);
      }
    }
  });

  it('education: groups, bells and lessons of the demo school, all groups', () => {
    const edu = playerEduSchema.parse(buildPreviewState('education', NOW).edu);
    expect(edu.own).toBeNull();
    expect(edu.groups.map((g) => g.name)).toContain('5-А');
    expect(edu.bells.length).toBeGreaterThanOrEqual(7);
    expect(edu.lessons.length).toBeGreaterThan(50);
    expect(edu.lessons.every((l) => l.g < edu.groups.length)).toBe(true);
  });

  it('sport: venues, sections and sessions refer to each other by valid indexes', () => {
    const sp = playerSportSchema.parse(buildPreviewState('sport', NOW).sport);
    expect(sp.own).toBeNull();
    expect(sp.venues.map((v) => v.name)).toContain('Басейн');
    expect(sp.sessions.length).toBeGreaterThan(10);
    for (const s of sp.sessions) {
      expect(s.k).toBeLessThan(sp.sections.length);
      expect(s.v).toBeLessThan(sp.venues.length);
    }
  });

  it('culture: the shows start today (Kyiv) and refer to valid events and halls', () => {
    const c = playerCultureSchema.parse(buildPreviewState('culture', NOW).culture);
    const today = kyivMoment(NOW).date;
    expect(c.own).toBeNull();
    expect(c.shows.some((s) => s.d === today)).toBe(true);
    for (const s of c.shows) {
      expect(s.n).toBeLessThan(c.events.length);
      expect(s.v).toBeLessThan(c.venues.length);
    }
    // The poster follows the instant: a day later, the dates move with it.
    const later = playerCultureSchema.parse(buildPreviewState('culture', NOW + 86_400_000).culture);
    expect(later.shows[0]?.d).not.toBe(c.shows[0]?.d);
  });

  it('transport: departures refer to valid routes and stops', () => {
    const tr = playerTransportSchema.parse(buildPreviewState('transport', NOW).transport);
    expect(tr.own).toBeNull();
    expect(tr.stops.length).toBeGreaterThan(1);
    expect(tr.deps.length).toBeGreaterThan(10);
    for (const d of tr.deps) {
      expect(d.r).toBeLessThan(tr.routes.length);
      expect(d.s).toBeLessThan(tr.stops.length);
    }
  });

  it('every state keeps Ukrainian and English rotation by default', () => {
    for (const tpl of PREVIEW_TEMPLATES) {
      const state = buildPreviewState(tpl, NOW);
      expect(state.langRotation.langs).toEqual(['uk', 'en']);
      expect(state.languages.map((l) => l.code)).toEqual(['uk', 'en']);
    }
  });
});

describe('isPreviewTemplate', () => {
  it('accepts the five templates and nothing else', () => {
    for (const tpl of PREVIEW_TEMPLATES) expect(isPreviewTemplate(tpl)).toBe(true);
    for (const bad of ['', 'Medical', 'admin', '__proto__', null, undefined, 3]) {
      expect(isPreviewTemplate(bad)).toBe(false);
    }
    const t: PreviewTemplate = 'sport';
    expect(isPreviewTemplate(t)).toBe(true);
  });
});
