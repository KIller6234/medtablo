import { describe, expect, it } from 'vitest';
import { playerStateSchema, translationsFor } from '../index.js';

const base = {
  serverTime: '2026-01-07T10:00:00.000Z',
  organization: { name: 'Клініка', subtitle: '', logoUrl: null },
  floor: null,
  look: { theme: 'blue', largeText: false },
  doctors: [
    {
      id: 'd1',
      floorNumber: 1,
      spec: 'Терапевт',
      name: 'Іваненко',
      cabinet: '1',
      hours: ['', '', '', '', ''],
      note: '',
      isOff: false,
    },
  ],
};

describe('playerStateSchema translations (4.3d)', () => {
  it('parses a state cached before 4.3d (no tr anywhere) and leaves tr absent', () => {
    const s = playerStateSchema.parse(base);
    expect(s.doctors[0]!.tr).toBeUndefined();
    expect(s.organization.tr).toBeUndefined();
  });

  it('keeps tr of doctors, the floor and the organization, strips unknown fields', () => {
    const s = playerStateSchema.parse({
      ...base,
      organization: { ...base.organization, tr: { de: { name: 'Klinik', evil: 'x' } } },
      floor: { number: 1, name: 'A', tr: { de: { name: 'Etage', shelter: 'Keller' } } },
      doctors: [{ ...base.doctors[0], tr: { de: { spec: 'Internist', extra: 1 } } }],
    });
    expect(s.doctors[0]!.tr).toEqual({ de: { spec: 'Internist' } });
    expect(s.organization.tr).toEqual({ de: { name: 'Klinik' } });
    expect(s.floor!.tr).toEqual({ de: { name: 'Etage', shelter: 'Keller' } });
  });

  it('rejects a malformed tr (wrong type, absurd length)', () => {
    const bad = { ...base.doctors[0], tr: { de: { spec: 5 } } };
    expect(playerStateSchema.safeParse({ ...base, doctors: [bad] }).success).toBe(false);
    const long = { ...base.doctors[0], tr: { de: { spec: 'x'.repeat(1000) } } };
    expect(playerStateSchema.safeParse({ ...base, doctors: [long] }).success).toBe(false);
  });
});

describe('translationsFor', () => {
  const raw = {
    de: { spec: 'Internist', name: ' ' },
    fr: { spec: 'Interniste' },
    uk: { spec: 'x' },
    xx: 'junk',
  };
  it('keeps only the asked languages and non-empty fields', () => {
    expect(translationsFor(raw, 'doctor', ['uk', 'de'])).toEqual({ de: { spec: 'Internist' } });
  });
  it('is undefined when nothing is left (field omitted from the JSON)', () => {
    expect(translationsFor(raw, 'doctor', ['pl'])).toBeUndefined();
    expect(translationsFor(raw, 'doctor', [])).toBeUndefined();
    expect(translationsFor(null, 'doctor', ['de'])).toBeUndefined();
  });
  it('never parses a stored language outside the rotation (identical output)', () => {
    let touched = 0;
    const stored: Record<string, unknown> = { de: { spec: 'Internist' } };
    for (const l of ['fr', 'pl', 'cs']) {
      Object.defineProperty(stored, l, {
        enumerable: true,
        get() {
          touched += 1;
          return { spec: 'garbage' };
        },
      });
    }
    const out = translationsFor(stored, 'doctor', ['uk', 'de']);
    expect(touched).toBe(0);
    expect(out).toEqual(translationsFor({ de: { spec: 'Internist' } }, 'doctor', ['uk', 'de']));
    expect(out).toEqual({ de: { spec: 'Internist' } });
    // A requested language is still read.
    expect(translationsFor(stored, 'doctor', ['fr'])).toEqual({ fr: { spec: 'garbage' } });
    expect(touched).toBe(1);
  });
});

describe('organization.logoUrl', () => {
  const hash = `${'b'.repeat(64)}-${'c'.repeat(32)}`;
  const parse = (logoUrl: unknown) =>
    playerStateSchema.parse({ ...base, organization: { name: 'a', subtitle: '', logoUrl } });
  it('accepts a content-addressed logo path and null', () => {
    expect(parse(`/api/player/logo/${hash}`).organization.logoUrl).toBe(`/api/player/logo/${hash}`);
    expect(parse(null).organization.logoUrl).toBeNull();
  });
  it('anything else (old cache, external URL, script) becomes no logo instead of failing the state', () => {
    for (const bad of [
      'https://evil.example/x.png',
      '/missing.png',
      'javascript:alert(1)',
      `/api/player/logo/${hash}x`,
      `/api/player/logo/${'b'.repeat(64)}`,
      7,
      undefined,
    ]) {
      expect(parse(bad).organization.logoUrl).toBeNull();
    }
  });
});

describe('playerStateSchema embed (ADR 0029)', () => {
  const embed = {
    url: 'https://news.example.com/a',
    placement: 'right',
    sizePct: 30,
    allow: ['news.example.com'],
    probe: { state: 'ok', at: '2026-12-18T10:00:00.000Z', reason: 'dropped on the wire' },
  };
  it('is absent in a state of an older server', () => {
    expect(playerStateSchema.parse(base).embed).toBeUndefined();
  });
  it('keeps a good block and strips the technical reason', () => {
    const s = playerStateSchema.parse({ ...base, embed });
    expect(s.embed).toEqual({ ...embed, probe: { state: 'ok', at: '2026-12-18T10:00:00.000Z' } });
  });
  it('drops a malformed block without failing the schedule', () => {
    for (const bad of [
      { ...embed, sizePct: 0 },
      { ...embed, sizePct: 250 },
      { ...embed, placement: 'left' },
      'x',
      { url: 1 },
    ]) {
      const s = playerStateSchema.parse({ ...base, embed: bad });
      expect(s.embed).toBeUndefined();
      expect(s.doctors).toHaveLength(1);
    }
  });
  it('a malformed probe is dropped, the block stays', () => {
    expect(
      playerStateSchema.parse({ ...base, embed: { ...embed, probe: { state: 'x' } } }).embed?.probe,
    ).toBeUndefined();
  });
});

describe('playerStateSchema board brand (P2.14)', () => {
  const withBoard = (board: unknown) =>
    playerStateSchema.parse({ ...base, organization: { ...base.organization, board } });
  it('a state cached before the brand has no board; a good block is kept', () => {
    expect(playerStateSchema.parse(base).organization.board).toBeUndefined();
    expect(
      withBoard({ bgColor: '#112233', footer: { uk: 'Привіт', en: 'Hi' } }).organization.board,
    ).toEqual({
      bgColor: '#112233',
      footer: { uk: 'Привіт', en: 'Hi' },
    });
  });
  it('a malformed block is dropped as a whole and never breaks the schedule', () => {
    const s = withBoard({ bgColor: 'url(javascript:1)', footer: { uk: 'x' } });
    expect(s.organization.board).toBeUndefined();
    expect(s.doctors).toHaveLength(1);
    expect(withBoard('nope').organization.board).toBeUndefined();
  });
});
