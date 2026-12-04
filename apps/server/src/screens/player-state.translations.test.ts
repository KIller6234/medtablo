import { gzipSync } from 'node:zlib';
import { playerStateSchema } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './test-kit.js';

// 4.3d: translations in /api/player/state (ADR 0011 amendment 4.3d).
let k: Kit;
const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const wipe = async () => {
  await k.db.doctor.deleteMany({ where: orgs() });
  await k.db.settings.deleteMany({ where: orgs() });
  await k.db.language.deleteMany({ where: orgs() });
  await k.db.organization.updateMany({
    where: { id: { in: [k.ids.org, k.ids.other] } },
    data: { translations: {} },
  });
};
beforeAll(async () => {
  k = await makeKit({ prefix: 'scr-tr' });
}, 600_000);
beforeEach(async () => {
  await wipe();
  await k.reset();
});
afterAll(async () => {
  await wipe();
  await k.close();
});

const hours = ['08:00–14:00', '', '', '', ''];
const lang = (code: string, org = k.ids.org) =>
  k.db.language.create({ data: { organizationId: org, code, name: code } });
const rotate = (langs: string[], org = k.ids.org) =>
  k.db.settings.create({
    data: { organizationId: org, langRotation: { langs, seconds: 15 }, alerts: {}, queue: {} },
  });
const doc = (floorId: string, name: string, translations: unknown, org = k.ids.org, sort = 0) =>
  k.db.doctor.create({
    data: {
      organizationId: org,
      floorId,
      spec: 'Терапевт',
      name,
      cabinet: '1',
      hours,
      sortOrder: sort,
      translations: translations as never,
    },
  });
const get = async (token: string) => {
  const r = await k.player('GET', '/api/player/state', { token, bumpFirst: true });
  expect(r.statusCode).toBe(200);
  return { raw: r.body, body: playerStateSchema.parse(r.json()) };
};

describe('player state: translations', () => {
  it('sends tr only for the rotation languages, non-empty fields only, never uk', async () => {
    const f = await k.floor(1);
    await lang('en');
    await lang('de');
    await lang('fr');
    await rotate(['uk', 'de']);
    await doc(f, 'Іваненко', {
      de: { spec: 'Internist', name: '  ', note: '' },
      en: { spec: 'Therapist' },
      fr: { spec: 'Interniste' },
      uk: { spec: 'x' },
    });
    const s = await k.pairScreen('Т', null);
    const { body, raw } = await get(s.token);
    expect(body.doctors[0]!.tr).toEqual({ de: { spec: 'Internist' } });
    expect(raw).not.toContain('Therapist');
    expect(raw).not.toContain('Interniste');
  });

  it('omits tr when the doctor has nothing for the rotation, and for an old row with {}', async () => {
    const f = await k.floor(1);
    await lang('de');
    await rotate(['uk', 'de']);
    await doc(f, 'А', { en: { spec: 'x' } }, k.ids.org, 0);
    await doc(f, 'Б', {}, k.ids.org, 1);
    const s = await k.pairScreen('Т', null);
    const { body, raw } = await get(s.token);
    expect(body.doctors.map((d) => d.tr)).toEqual([undefined, undefined]);
    expect(raw).not.toContain('"tr"');
  });

  it('a bad stored row never breaks the state: bad parts dropped, the rest stays', async () => {
    const f = await k.floor(1);
    await lang('de');
    await rotate(['uk', 'de']);
    await doc(f, 'А', 'not an object', k.ids.org, 0);
    await doc(f, 'Б', [1, 2], k.ids.org, 1);
    await doc(
      f,
      'В',
      { de: { spec: 5, name: 'Name\u0007x', note: 'Notiz', __bogus: 'x' }, 'D E': { spec: 'x' } },
      k.ids.org,
      2,
    );
    await doc(f, 'Г', { de: { spec: 'x'.repeat(500) } }, k.ids.org, 3);
    const s = await k.pairScreen('Т', null);
    const { body } = await get(s.token);
    expect(body.doctors.map((d) => d.tr)).toEqual([
      undefined,
      undefined,
      { de: { note: 'Notiz' } },
      undefined,
    ]);
  });

  it('a floor screen gets the translations of its own doctors and its own floor only', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await k.db.floor.update({
      where: { id: f1 },
      data: { translations: { de: { name: 'Erdgeschoss', shelter: 'Keller 1' } } },
    });
    await k.db.floor.update({
      where: { id: f2 },
      data: { translations: { de: { name: 'Obergeschoss' } } },
    });
    await lang('de');
    await rotate(['uk', 'de']);
    await doc(f1, 'Свій', { de: { name: 'Eigener' } });
    await doc(f2, 'Чужий', { de: { name: 'Fremder' } });
    const s = await k.pairScreen('Т', f1);
    const { body, raw } = await get(s.token);
    expect(body.floor!.tr).toEqual({ de: { name: 'Erdgeschoss', shelter: 'Keller 1' } });
    expect(body.doctors.map((d) => d.tr)).toEqual([{ de: { name: 'Eigener' } }]);
    expect(raw).not.toContain('Fremder');
    expect(raw).not.toContain('Obergeschoss');
    // The all-floors screen sees both doctors, no floor object.
    const all = await get((await k.pairScreen('Все', null)).token);
    expect(all.body.floor).toBeNull();
    expect(all.body.doctors.map((d) => d.tr?.de?.name)).toEqual(['Eigener', 'Fremder']);
  });

  it('carries the organization name and subtitle translations', async () => {
    await k.db.organization.update({
      where: { id: k.ids.org },
      data: {
        translations: { de: { name: 'Klinik', subtitle: 'Poliklinik' }, en: { name: 'No' } },
      },
    });
    await lang('de');
    await rotate(['uk', 'de']);
    const s = await k.pairScreen('Т', null);
    const { body } = await get(s.token);
    expect(body.organization.tr).toEqual({ de: { name: 'Klinik', subtitle: 'Poliklinik' } });
  });

  it('tenant isolation: translations of another organization never leak', async () => {
    const mine = await k.floor(1);
    const theirs = await k.floor(1, k.ids.other);
    await lang('de');
    await lang('de', k.ids.other);
    await rotate(['uk', 'de']);
    await rotate(['uk', 'de'], k.ids.other);
    await doc(mine, 'Мій', { de: { name: 'Meiner' } });
    await doc(theirs, 'Чужий', { de: { name: 'SECRET-FOREIGN' } }, k.ids.other);
    await k.db.organization.update({
      where: { id: k.ids.other },
      data: { translations: { de: { name: 'SECRET-ORG' } } },
    });
    const s = await k.pairScreen('Т', mine);
    const { raw } = await get(s.token);
    expect(raw).toContain('Meiner');
    expect(raw).not.toContain('SECRET');
  });

  it('a disabled or unknown rotation language carries no translations', async () => {
    const f = await k.floor(1);
    await k.db.language.create({
      data: { organizationId: k.ids.org, code: 'de', name: 'de', enabled: false },
    });
    await rotate(['uk', 'de', 'pl']);
    await doc(f, 'А', { de: { spec: 'Internist' }, pl: { spec: 'Internista' } });
    const s = await k.pairScreen('Т', null);
    const { raw } = await get(s.token);
    expect(raw).not.toContain('Internist');
  });
});

describe('player state: size budget (ADR 0011: whole state <= 50 KB gzip)', () => {
  const EXTRA = ['en', 'de', 'pl', 'cs'];
  // Deterministic "natural" text: words from a 500-word vocabulary built of syllables (the entropy
  // of a real specialty or note list, not of random letters, which no text ever resembles).
  const SYL = [
    'ка',
    'ло',
    'ри',
    'сте',
    'мон',
    'дер',
    'ні',
    'ва',
    'ту',
    'ге',
    'ро',
    'лі',
    'пе',
    'бі',
  ];
  let seed = 7;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  let VOCAB: string[] = [];
  /** Reseeded at the start of every `build`, so the numbers do not depend on the test order. */
  const reseed = () => {
    seed = 7;
    VOCAB = Array.from({ length: 500 }, () =>
      Array.from({ length: 2 + rnd(3) }, () => SYL[rnd(SYL.length)]!).join(''),
    );
  };
  /** Up to `max` characters of whole vocabulary words, close to it (a field "at length"). */
  const words = (max: number) => {
    let out = '';
    for (;;) {
      const w = VOCAB[rnd(VOCAB.length)]!;
      const next = out ? `${out} ${w}` : w;
      if (next.length > max) return out || w.slice(0, max);
      out = next;
    }
  };

  async function build(fieldLens: { spec: number; name: number; note: number }) {
    reseed();
    const f = await k.floor(1);
    for (const c of EXTRA) await lang(c);
    await rotate(['uk', ...EXTRA]);
    const text = (_i: number, n: number) => words(n);
    await k.db.doctor.createMany({
      data: Array.from({ length: 200 }, (_, i) => ({
        organizationId: k.ids.org,
        floorId: f,
        spec: text(i, 30),
        name: text(i + 1000, 28),
        cabinet: String(100 + i),
        hours,
        note: text(i + 2000, 20),
        sortOrder: i,
        translations: Object.fromEntries(
          EXTRA.map((c, j) => [
            c,
            {
              spec: text(i * 7 + j, fieldLens.spec),
              name: text(i * 11 + j, fieldLens.name),
              note: text(i * 13 + j, fieldLens.note),
            },
          ]),
        ),
      })),
    });
    const s = await k.pairScreen('Т', null);
    const { raw, body } = await get(s.token);
    expect(body.doctors).toHaveLength(200);
    expect(body.doctors[0]!.tr).toBeDefined();
    return { raw, gz: gzipSync(raw).length };
  }

  it('200 doctors x 4 extra languages, realistic lengths: well under 50 KB gzip', async () => {
    const { raw, gz } = await build({ spec: 30, name: 28, note: 20 });
    console.info(`state size realistic: ${raw.length} bytes, ${gz} gzip`);
    expect(gz).toBeLessThanOrEqual(50 * 1024);
  }, 60_000);

  it('EXTREME case (every doctor 60/60/100 characters in all 4 languages) is above the budget: regression ceiling 64 KB', async () => {
    // Regression ceiling, not the budget: it documents where the single JSON stops being enough
    // (about 58 KB gzip here). Beyond that the ADR fallback (per-language endpoint) applies.
    const { raw, gz } = await build({ spec: 60, name: 60, note: 100 });
    console.info(`state size extreme fields: ${raw.length} bytes, ${gz} gzip`);
    expect(gz).toBeLessThanOrEqual(64 * 1024);
  }, 60_000);
});
