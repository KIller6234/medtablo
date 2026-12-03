import { playerStateSchema, STRING_KEYS } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { errCode, makeKit, type Kit } from '../screens/test-kit.js';
import { audit, doctor, lang, wipe } from './test-helpers.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'lang' });
}, 600_000);
beforeEach(async () => {
  await wipe(k);
  await k.reset();
});
afterAll(async () => {
  await wipe(k);
  await k.close();
});

const URL = '/api/languages';
const seedBuiltins = async () => {
  await lang(k, 'uk', { name: 'Українська' });
  await lang(k, 'en', { name: 'English' });
};
const post = (who: string | undefined, payload: unknown) => k.call('POST', URL, who, payload);
const rows = (org = k.ids.org) => k.db.language.findMany({ where: { organizationId: org } });

describe('GET /api/languages', () => {
  it('needs a session; every role reads, uncached', async () => {
    expect((await k.call('GET', URL)).statusCode).toBe(401);
    await seedBuiltins();
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', URL, who);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
    }
  });

  it('lists uk first, then by creation; flags, rotation and translated/total counters', async () => {
    await lang(k, 'en', { name: 'English' });
    await lang(k, 'de', { name: 'Deutsch', strings: { doctor: 'Arzt', name: 'Name', bogus: 'x' } });
    await lang(k, 'uk', { name: 'Українська' });
    await lang(k, 'fr', { name: 'Français', enabled: false });
    const floor = await k.floor(1);
    await doctor(k, floor, { translations: { de: { spec: 'Chirurg' } } });
    await doctor(k, floor, { note: '', translations: { de: { name: 'Iwan', note: 'x' } } });
    await k.db.floor.update({
      where: { id: floor },
      data: { name: 'Erdgeschoss', shelter: '', translations: { de: { name: 'EG' } } },
    });
    await k.db.settings.create({
      data: {
        organizationId: k.ids.org,
        langRotation: { langs: ['uk', 'de'], seconds: 20 },
        alerts: {},
        queue: {},
      },
    });
    const items = (
      (await k.call('GET', URL, 'viewer')).json() as { items: Record<string, unknown>[] }
    ).items;
    expect(items.map((i) => i.code)).toEqual(['uk', 'en', 'de', 'fr']);
    const by = Object.fromEntries(items.map((i) => [i.code, i]));
    expect(by.uk).toMatchObject({ builtin: true, enabled: true, inRotation: true });
    expect(by.en).toMatchObject({ builtin: true, inRotation: false });
    // Ukrainian is the source: complete by definition
    expect(by.uk).toMatchObject({ doctors: { done: 4, total: 4 }, floors: { done: 1, total: 1 } });
    expect(by.fr).toMatchObject({ enabled: false, inRotation: false });
    expect(by.de).toMatchObject({
      builtin: false,
      inRotation: true,
      strings: { done: 2, total: STRING_KEYS.length },
      doctors: { done: 2, total: 4 }, // spec+name of two doctors (their notes are blank, so not counted)
      floors: { done: 1, total: 1 },
    });
    expect(by.fr).toMatchObject({
      strings: { done: 0, total: STRING_KEYS.length },
      doctors: { done: 0, total: 4 },
    });
  });

  it('shows a synthetic uk row when none is stored and never leaks other organizations', async () => {
    await lang(k, 'pl', { name: 'Polski' }, k.ids.other);
    const items = ((await k.call('GET', URL, 'admin')).json() as { items: { code: string }[] })
      .items;
    expect(items.map((i) => i.code)).toEqual(['uk']);
  });

  it('survives damaged stored translations and strings', async () => {
    await seedBuiltins();
    await lang(k, 'de', { strings: 'junk' });
    const floor = await k.floor(1);
    await doctor(k, floor, { translations: 'junk' });
    await doctor(k, floor, { translations: { de: 'x', __proto__: 1, uk: { spec: 'y' } } });
    expect((await k.call('GET', URL, 'admin')).statusCode).toBe(200);
  });
});

describe('POST /api/languages', () => {
  it('admin creates: canonical code, empty strings, enabled, not built in, NOT in the rotation', async () => {
    await seedBuiltins();
    const r = await post('admin', { code: 'pt-br', name: '  Português ' });
    expect(r.statusCode).toBe(201);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toMatchObject({
      code: 'pt-BR',
      name: 'Português',
      enabled: true,
      builtin: false,
      inRotation: false,
      strings: { done: 0, total: STRING_KEYS.length },
    });
    const row = (await rows()).find((l) => l.code === 'pt-BR')!;
    expect(row).toMatchObject({
      strings: {},
      builtin: false,
      enabled: true,
      organizationId: k.ids.org,
    });
    expect(await k.db.settings.findUnique({ where: { organizationId: k.ids.org } })).toBeNull();
  });

  it('journals the creation with the code only, no name text', async () => {
    await post('admin', { code: 'de', name: 'SecretNameXYZ' });
    const a = await audit(k, 'language');
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ action: 'create', entityId: 'de' });
    expect(JSON.stringify(a[0]!.details)).not.toContain('SecretNameXYZ');
  });

  it('refuses editor, viewer, anonymous', async () => {
    expect((await post('editor', { code: 'de', name: 'D' })).statusCode).toBe(403);
    expect((await post('viewer', { code: 'de', name: 'D' })).statusCode).toBe(403);
    expect((await post(undefined, { code: 'de', name: 'D' })).statusCode).toBe(401);
    expect(await rows()).toHaveLength(0);
  });

  it('rejects bad bodies', async () => {
    for (const bad of [
      {},
      { code: 'de' },
      { name: 'D' },
      { code: 'german', name: 'D' },
      { code: 'de', name: '' },
      { code: 'de', name: 'a'.repeat(81) },
      { code: 'de', name: 'a‮b' },
      { code: 'de', name: 'D', builtin: true },
      { code: 'de', name: 'D', organizationId: k.ids.other },
      { code: 'de', name: 'D', strings: { doctor: 'x' } },
    ]) {
      const r = await post('admin', bad);
      expect(r.statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect(await rows()).toHaveLength(0);
  });

  it('409 language_exists for a duplicate (also in another spelling) and for uk/en', async () => {
    await seedBuiltins();
    await post('admin', { code: 'de', name: 'Deutsch' });
    for (const code of ['de', 'DE', 'uk', 'en']) {
      const r = await post('admin', { code, name: 'X' });
      expect(r.statusCode, code).toBe(409);
      expect(errCode(r)).toBe('language_exists');
    }
  });

  it('the same code in another organization is allowed (unique per organization)', async () => {
    await lang(k, 'de', {}, k.ids.other);
    expect((await post('admin', { code: 'de', name: 'D' })).statusCode).toBe(201);
  });

  it('two parallel creations of one code: one 201, the other 409, one row', async () => {
    const rs = await Promise.all([1, 2, 3].map(() => post('admin', { code: 'fr', name: 'F' })));
    const codes = rs.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c !== 201).every((c) => c === 409)).toBe(true);
    expect((await rows()).filter((l) => l.code === 'fr')).toHaveLength(1);
  });

  it('409 language_limit at 30 languages', async () => {
    const codes = Array.from(
      { length: 30 },
      (_, i) => `${i < 26 ? 'a' : 'b'}${String.fromCharCode(97 + (i % 26))}`,
    );
    await k.db.language.createMany({
      data: codes.map((code) => ({ organizationId: k.ids.org, code, name: code })),
    });
    const r = await post('admin', { code: 'zz', name: 'Z' });
    expect(r.statusCode).toBe(409);
    expect(errCode(r)).toBe('language_limit');
  });
});

describe('PATCH /api/languages/:code', () => {
  const patch = (who: string | undefined, code: string, payload: unknown) =>
    k.call('PATCH', `${URL}/${code}`, who, payload);

  it('admin renames and disables/enables a custom language', async () => {
    await seedBuiltins();
    await lang(k, 'de', { name: 'Old' });
    expect((await patch('admin', 'de', { name: 'Deutsch', enabled: false })).json()).toMatchObject({
      code: 'de',
      name: 'Deutsch',
      enabled: false,
    });
    expect((await rows()).find((l) => l.code === 'de')).toMatchObject({
      name: 'Deutsch',
      enabled: false,
    });
    expect((await patch('admin', 'de', { enabled: true })).statusCode).toBe(200);
  });

  it('built-ins: names are fixed; uk cannot be disabled; en can be disabled and enabled', async () => {
    await seedBuiltins();
    const a = await patch('admin', 'uk', { name: 'Ukr' });
    expect(a.statusCode).toBe(400);
    expect(errCode(a)).toBe('language_builtin');
    const b = await patch('admin', 'en', { name: 'Eng' });
    expect(errCode(b)).toBe('language_builtin');
    const c = await patch('admin', 'uk', { enabled: false });
    expect(c.statusCode).toBe(409);
    expect(errCode(c)).toBe('language_required');
    expect((await patch('admin', 'en', { enabled: false })).statusCode).toBe(200);
    expect((await rows()).find((l) => l.code === 'en')!.enabled).toBe(false);
    expect((await patch('admin', 'en', { enabled: true })).statusCode).toBe(200);
    // the same name as stored is not a rename
    expect((await patch('admin', 'en', { enabled: true, name: 'English' })).statusCode).toBe(200);
  });

  it('a disabled language leaves the effective rotation (the board skips it)', async () => {
    await seedBuiltins();
    expect((await patch('admin', 'en', { enabled: false })).statusCode).toBe(200);
    expect((await k.call('GET', '/api/settings/lang-rotation', 'admin')).json()).toMatchObject({
      langs: ['uk'],
    });
  });

  it('refuses editor/viewer/anonymous, bad bodies, unknown and foreign codes', async () => {
    await lang(k, 'de');
    await lang(k, 'pl', {}, k.ids.other);
    expect((await patch('editor', 'de', { enabled: false })).statusCode).toBe(403);
    expect((await patch('viewer', 'de', { enabled: false })).statusCode).toBe(403);
    expect((await patch(undefined, 'de', { enabled: false })).statusCode).toBe(401);
    for (const bad of [{}, { code: 'x' }, { enabled: 'no' }, { builtin: true }, { name: '' }]) {
      expect((await patch('admin', 'de', bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await patch('admin', 'fr', { enabled: false })).statusCode).toBe(404);
    expect((await patch('admin', 'pl', { enabled: false })).statusCode).toBe(404);
    expect((await patch('admin', '__proto__', { enabled: false })).statusCode).toBe(400);
    expect((await rows(k.ids.other))[0]!.enabled).toBe(true);
  });

  it('no-op: nothing written, nothing journaled; a change is journaled without the name', async () => {
    await lang(k, 'de', { name: 'Deutsch' });
    const before = (await rows())[0]!.updatedAt;
    expect((await patch('admin', 'de', { name: 'Deutsch', enabled: true })).statusCode).toBe(200);
    expect(await audit(k, 'language')).toHaveLength(0);
    expect((await rows())[0]!.updatedAt).toEqual(before);
    await patch('admin', 'de', { name: 'SecretNameXYZ' });
    const a = await audit(k, 'language');
    expect(a).toHaveLength(1);
    expect(JSON.stringify(a[0]!.details)).not.toContain('SecretNameXYZ');
  });
});

describe('DELETE /api/languages/:code', () => {
  const del = (who: string | undefined, code: string) => k.call('DELETE', `${URL}/${code}`, who);

  it('built-ins cannot be deleted; unknown/foreign is 404; only admin', async () => {
    await seedBuiltins();
    await lang(k, 'pl', {}, k.ids.other);
    for (const code of ['uk', 'en']) {
      const r = await del('admin', code);
      expect(r.statusCode).toBe(409);
      expect(errCode(r)).toBe('language_builtin');
    }
    expect((await del('admin', 'xx')).statusCode).toBe(404);
    expect((await del('admin', 'pl')).statusCode).toBe(404);
    expect((await del('editor', 'en')).statusCode).toBe(403);
    expect((await del('viewer', 'en')).statusCode).toBe(403);
    expect((await del(undefined, 'en')).statusCode).toBe(401);
    expect(await rows(k.ids.other)).toHaveLength(1);
  });

  it('removes the row, every translations[code] of doctors, floors and the organization, and the rotation entry', async () => {
    await seedBuiltins();
    await lang(k, 'de', { name: 'Deutsch', strings: { doctor: 'Arzt' } });
    await lang(k, 'fr', { name: 'Français' });
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    const d1 = await doctor(k, f1, {
      translations: { de: { spec: 'Chirurg' }, fr: { spec: 'Chirurgien' } },
    });
    const d2 = await doctor(k, f2, { translations: { fr: { spec: 'Chirurgien' } } });
    const d3 = await doctor(k, f2, { translations: { de: { name: 'Iwan' } } });
    await k.db.floor.update({
      where: { id: f1 },
      data: { translations: { de: { name: 'EG' }, fr: { name: 'RdC' } } },
    });
    await k.db.organization.update({
      where: { id: k.ids.org },
      data: { translations: { de: { name: 'Klinik' }, fr: { name: 'Clinique' } } },
    });
    const fOther = await k.floor(1, k.ids.other);
    const dOther = await doctor(
      k,
      fOther,
      { translations: { de: { spec: 'Foreign' } } },
      k.ids.other,
    );
    // The raw SQL of the delete must carry the tenant in every statement: foreign floor and
    // organization rows holding the same code survive.
    await k.db.floor.update({
      where: { id: fOther },
      data: { translations: { de: { name: 'Fremd EG' } } },
    });
    await k.db.organization.update({
      where: { id: k.ids.other },
      data: { translations: { de: { name: 'Fremde Klinik' } } },
    });
    await lang(k, 'de', { name: 'Deutsch' }, k.ids.other);
    await k.db.settings.create({
      data: {
        organizationId: k.ids.org,
        langRotation: { langs: ['uk', 'de', 'fr', 'en'], seconds: 25 },
        alerts: {},
        queue: {},
      },
    });

    const r = await del('admin', 'de');
    expect(r.statusCode).toBe(204);
    expect((await rows()).map((l) => l.code).sort()).toEqual(['en', 'fr', 'uk']);
    const tr = async (id: string) =>
      (await k.db.doctor.findUniqueOrThrow({ where: { id } })).translations;
    expect(await tr(d1.id)).toEqual({ fr: { spec: 'Chirurgien' } });
    expect(await tr(d2.id)).toEqual({ fr: { spec: 'Chirurgien' } });
    expect(await tr(d3.id)).toEqual({});
    expect((await k.db.floor.findUniqueOrThrow({ where: { id: f1 } })).translations).toEqual({
      fr: { name: 'RdC' },
    });
    expect(
      (await k.db.organization.findUniqueOrThrow({ where: { id: k.ids.org } })).translations,
    ).toEqual({
      fr: { name: 'Clinique' },
    });
    expect(
      (await k.db.settings.findUniqueOrThrow({ where: { organizationId: k.ids.org } }))
        .langRotation,
    ).toEqual({
      langs: ['uk', 'fr', 'en'],
      seconds: 25,
    });
    // another organization is untouched, even with the same code
    expect(await tr(dOther.id)).toEqual({ de: { spec: 'Foreign' } });
    expect((await k.db.floor.findUniqueOrThrow({ where: { id: fOther } })).translations).toEqual({
      de: { name: 'Fremd EG' },
    });
    expect(
      (await k.db.organization.findUniqueOrThrow({ where: { id: k.ids.other } })).translations,
    ).toEqual({ de: { name: 'Fremde Klinik' } });
    expect((await rows(k.ids.other)).map((l) => l.code)).toEqual(['de']);
  });

  it('deletes 2000 doctors worth of translations in one statement per table, junk rows survive', async () => {
    await seedBuiltins();
    await lang(k, 'de');
    const f = await k.floor(1);
    await k.db.doctor.createMany({
      data: Array.from({ length: 2000 }, (_, i) => ({
        organizationId: k.ids.org,
        floorId: f,
        spec: `S${i}`,
        name: `N${i}`,
        hours: ['', '', '', '', ''],
        translations:
          i % 3 === 0 ? { de: { spec: 'x' }, fr: { spec: 'y' } } : i % 3 === 1 ? 'de' : {},
      })),
    });
    const other = await doctor(
      k,
      await k.floor(1, k.ids.other),
      { translations: { de: { spec: 'F' } } },
      k.ids.other,
    );
    const t0 = Date.now();
    expect((await del('admin', 'de')).statusCode).toBe(204);
    expect(Date.now() - t0).toBeLessThan(10_000);
    const left = await k.db.doctor.findMany({
      where: { organizationId: k.ids.org },
      select: { translations: true },
    });
    expect(left).toHaveLength(2000);
    expect(left.filter((d) => JSON.stringify(d.translations).includes('"de":{')).length).toBe(0);
    expect(
      left.filter((d) => JSON.stringify(d.translations) === '{"fr":{"spec":"y"}}'),
    ).toHaveLength(667);
    expect(left.filter((d) => d.translations === 'de')).toHaveLength(667); // not an object: untouched
    expect((await k.db.doctor.findUniqueOrThrow({ where: { id: other.id } })).translations).toEqual(
      { de: { spec: 'F' } },
    );
    const a = await audit(k, 'language');
    expect(a[0]!.details).toMatchObject({ doctors: 667 });
  }, 60_000);

  it('a rotation that only held the deleted language falls back to uk, never empty', async () => {
    await seedBuiltins();
    await lang(k, 'de');
    await k.db.settings.create({
      data: {
        organizationId: k.ids.org,
        langRotation: { langs: ['de'], seconds: 40 },
        alerts: { siren: true },
        queue: { enabled: false },
      },
    });
    expect((await del('admin', 'de')).statusCode).toBe(204);
    const s = await k.db.settings.findUniqueOrThrow({ where: { organizationId: k.ids.org } });
    expect(s.langRotation).toEqual({ langs: ['uk'], seconds: 40 });
    // only its own column is written
    expect(s.alerts).toEqual({ siren: true });
    expect(s.queue).toEqual({ enabled: false });
  });

  it('works with no Settings row (nothing created) and leaves other rows untouched', async () => {
    await seedBuiltins();
    await lang(k, 'de');
    expect((await del('admin', 'de')).statusCode).toBe(204);
    expect(await k.db.settings.findUnique({ where: { organizationId: k.ids.org } })).toBeNull();
  });

  it('journals counters only', async () => {
    await seedBuiltins();
    await lang(k, 'de', { name: 'SecretNameXYZ', strings: { doctor: 'SecretStringXYZ' } });
    const f = await k.floor(1);
    await doctor(k, f, { translations: { de: { spec: 'SecretSpecXYZ' } } });
    await del('admin', 'de');
    const a = await audit(k, 'language');
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ action: 'delete', entityId: 'de' });
    expect(a[0]!.details).toMatchObject({ doctors: 1, floors: 0, organization: 0 });
    expect(JSON.stringify(a[0]!.details)).not.toMatch(/Secret/);
  });

  it('keeps /api/player/state valid for a screen after the language of its rotation is deleted', async () => {
    await seedBuiltins();
    await lang(k, 'de', { name: 'Deutsch', strings: { doctor: 'Arzt' } });
    const floor = await k.floor(1);
    await doctor(k, floor, { translations: { de: { spec: 'Chirurg' } } });
    await k.db.settings.create({
      data: {
        organizationId: k.ids.org,
        langRotation: { langs: ['uk', 'de'], seconds: 20 },
        alerts: {},
        queue: {},
      },
    });
    const { token } = await k.pairScreen('Екран', floor);
    const state = async () => k.player('GET', '/api/player/state', { token });
    const before = await state();
    expect(before.statusCode).toBe(200);
    expect(playerStateSchema.parse(before.json()).langRotation.langs).toEqual(['uk', 'de']);
    expect((await del('admin', 'de')).statusCode).toBe(204);
    const after = await state();
    expect(after.statusCode).toBe(200);
    const parsed = playerStateSchema.parse(after.json());
    expect(parsed.langRotation.langs).toEqual(['uk']);
    expect(parsed.languages.map((l) => l.code)).toEqual(['uk']);
    expect(parsed.doctors).toHaveLength(1);
  });

  it('a language deleted while a PATCH of its strings runs gives 404 or 409, never a half state', async () => {
    await seedBuiltins();
    await lang(k, 'de');
    const [a, b] = await Promise.all([
      del('admin', 'de'),
      k.call('PATCH', `${URL}/de/strings`, 'admin', { strings: { doctor: 'Arzt' } }),
    ]);
    expect([204, 409]).toContain(a.statusCode);
    expect([200, 404, 409]).toContain(b.statusCode);
    // the row is gone exactly when the delete answered 204
    expect((await rows()).some((l) => l.code === 'de')).toBe(a.statusCode !== 204);
  });
});
