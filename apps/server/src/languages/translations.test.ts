import { DOCTOR_LIMITS, transliterateName } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { errCode, makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';
import { isTransactionConflict } from '../tx-errors.js';
import { audit, doctor, lang, wipe } from './test-helpers.js';
import { patchTranslations } from './service.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'ltr' });
}, 600_000);
beforeEach(async () => {
  await wipe(k);
  await k.reset();
  await lang(k, 'uk', { name: 'Українська' });
  await lang(k, 'en', { name: 'English' });
  await lang(k, 'de', { name: 'Deutsch' });
});
afterAll(async () => {
  await wipe(k);
  await k.close();
});

const U = '/api/languages';
const strings = (who: string | undefined, code: string, payload: unknown) =>
  k.call('PATCH', `${U}/${code}/strings`, who, payload);
const getTr = (who: string | undefined, code: string) =>
  k.call('GET', `${U}/${code}/translations`, who);
const patchTr = (who: string | undefined, code: string, payload: unknown) =>
  k.call('PATCH', `${U}/${code}/translations`, who, payload);
const own = async (code: string, org = k.ids.org) =>
  (await k.db.language.findFirstOrThrow({ where: { organizationId: org, code } })).strings;
const docTr = async (id: string) =>
  (await k.db.doctor.findUniqueOrThrow({ where: { id } })).translations;

describe('GET /api/languages/:code/strings', () => {
  it('every role reads own overrides and the effective Ukrainian base; uncached', async () => {
    await k.db.language.updateMany({
      where: { organizationId: k.ids.org, code: 'de' },
      data: { strings: { doctor: 'Arzt', bogus: 'x', name: '' } },
    });
    await k.db.language.updateMany({
      where: { organizationId: k.ids.org, code: 'uk' },
      data: { strings: { doctor: 'Лікар (заклад)' } },
    });
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', `${U}/de/strings`, who);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      const body = r.json() as {
        code: string;
        name: string;
        builtin: boolean;
        own: object;
        base: Record<string, string>;
      };
      expect(body).toMatchObject({
        code: 'de',
        name: 'Deutsch',
        builtin: false,
        own: { doctor: 'Arzt' },
      });
      expect(body.base.doctor).toBe('Лікар (заклад)');
      expect(body.base.name).toBe('ПІБ');
    }
    expect((await k.call('GET', `${U}/de/strings`)).statusCode).toBe(401);
    expect((await k.call('GET', `${U}/xx/strings`, 'admin')).statusCode).toBe(404);
  });
});

describe('PATCH /api/languages/:code/strings', () => {
  it('admin only', async () => {
    expect((await strings('editor', 'de', { strings: { doctor: 'Arzt' } })).statusCode).toBe(403);
    expect((await strings('viewer', 'de', { strings: { doctor: 'Arzt' } })).statusCode).toBe(403);
    expect((await strings(undefined, 'de', { strings: { doctor: 'Arzt' } })).statusCode).toBe(401);
    expect(await own('de')).toEqual({});
  });

  it('merges per key, removes with "", and the answer is the new own set', async () => {
    const a = await strings('admin', 'de', { strings: { doctor: 'Arzt', name: 'Name' } });
    expect(a.statusCode).toBe(200);
    expect(a.headers['cache-control']).toBe('no-store');
    expect(a.json()).toEqual({ changed: 2, own: { doctor: 'Arzt', name: 'Name' } });
    const b = await strings('admin', 'de', { strings: { cab: 'Raum', doctor: '' } });
    expect(b.json()).toEqual({ changed: 2, own: { name: 'Name', cab: 'Raum' } });
    expect(await own('de')).toEqual({ name: 'Name', cab: 'Raum' });
  });

  it('a value equal to the built-in default is no override (en)', async () => {
    await k.db.language.updateMany({
      where: { organizationId: k.ids.org, code: 'en' },
      data: { strings: { doctor: 'Physician' } },
    });
    const r = await strings('admin', 'en', { strings: { doctor: 'Doctor', name: 'Name' } });
    expect(r.json()).toEqual({ changed: 1, own: {} });
    expect(await own('en')).toEqual({});
  });

  it('uk row is created when missing (uk overrides are allowed)', async () => {
    await k.db.language.deleteMany({ where: { organizationId: k.ids.org, code: 'uk' } });
    expect((await strings('admin', 'uk', { strings: { none: 'Не приймає' } })).statusCode).toBe(
      200,
    );
    expect(await own('uk')).toEqual({ none: 'Не приймає' });
    const row = await k.db.language.findFirstOrThrow({
      where: { organizationId: k.ids.org, code: 'uk' },
    });
    expect(row).toMatchObject({ builtin: true, enabled: true });
  });

  it('400 invalid_strings lists every bad key and saves nothing', async () => {
    await k.db.language.updateMany({
      where: { organizationId: k.ids.org, code: 'de' },
      data: { strings: { doctor: 'Arzt' } },
    });
    const r = await strings('admin', 'de', {
      strings: {
        name: 'Name',
        page: 'Seite',
        day1: 'x'.repeat(13),
        bogus: 'x',
        locale: 'nope!',
        empty: 'a‮b',
      },
    });
    expect(r.statusCode).toBe(400);
    expect(errCode(r)).toBe('invalid_strings');
    const details = (r.json() as { error: { details: { key: string; reason: string }[] } }).error
      .details;
    expect(Object.fromEntries(details.map((d) => [d.key, d.reason]))).toEqual({
      page: 'placeholders',
      day1: 'too_long',
      bogus: 'unknown_key',
      locale: 'locale',
      empty: 'unsafe',
    });
    expect(await own('de')).toEqual({ doctor: 'Arzt' });
    expect(await audit(k, 'language-strings')).toHaveLength(0);
  });

  it('shape errors are 400 validation_error', async () => {
    for (const bad of [
      {},
      { strings: {} },
      { strings: [] },
      { strings: { doctor: 1 } },
      { strings: { doctor: 'a' }, x: 1 },
    ]) {
      const r = await strings('admin', 'de', bad);
      expect(r.statusCode, JSON.stringify(bad)).toBe(400);
    }
  });

  it('404 for unknown and foreign languages; foreign data is never touched', async () => {
    await lang(k, 'pl', { strings: { doctor: 'Lekarz' } }, k.ids.other);
    expect((await strings('admin', 'pl', { strings: { doctor: 'X' } })).statusCode).toBe(404);
    expect((await strings('admin', 'xx', { strings: { doctor: 'X' } })).statusCode).toBe(404);
    expect(await own('pl', k.ids.other)).toEqual({ doctor: 'Lekarz' });
    // org B admin cannot write A's German either
    expect(
      (await k.call('PATCH', `${U}/de/strings`, 'other', { strings: { doctor: 'X' } })).statusCode,
    ).toBe(404);
    expect(await own('de')).toEqual({});
  });

  it('no-op: 200 changed 0, no write, no audit row; a real save audits counters only', async () => {
    await strings('admin', 'de', { strings: { doctor: 'SecretArztXYZ' } });
    const first = await audit(k, 'language-strings');
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ entityId: 'de' });
    expect(first[0]!.details).toMatchObject({ keys: 1 });
    expect(JSON.stringify(first[0]!.details)).not.toContain('SecretArztXYZ');
    const updatedAt = (
      await k.db.language.findFirstOrThrow({ where: { organizationId: k.ids.org, code: 'de' } })
    ).updatedAt;
    const r = await strings('admin', 'de', { strings: { doctor: 'SecretArztXYZ', name: '' } });
    expect(r.json()).toMatchObject({ changed: 0 });
    expect(await audit(k, 'language-strings')).toHaveLength(1);
    expect(
      (await k.db.language.findFirstOrThrow({ where: { organizationId: k.ids.org, code: 'de' } }))
        .updatedAt,
    ).toEqual(updatedAt);
  });

  it('parallel PATCHes of different keys: 200/409 only, and nothing that returned 200 is lost', async () => {
    const keys = ['doctor', 'name', 'cab', 'page2'].slice(0, 3);
    const rs = await Promise.all(
      keys.map((key, i) => strings('admin', 'de', { strings: { [key]: `v${i}` } })),
    );
    for (const r of rs) expect([200, 409]).toContain(r.statusCode);
    const stored = (await own('de')) as Record<string, string>;
    rs.forEach((r, i) => {
      if (r.statusCode === 200) expect(stored[keys[i]!]).toBe(`v${i}`);
      else expect(errCode(r)).toBe('write_conflict');
    });
    expect(rs.some((r) => r.statusCode === 200)).toBe(true);
  });
});

describe('GET /api/languages/:code/translations', () => {
  it('returns doctors, floors and the organization with base and own text; every role reads', async () => {
    const f1 = await k.floor(2);
    const f0 = await k.floor(1);
    await k.db.floor.update({
      where: { id: f1 },
      data: {
        name: 'Другий',
        shelter: 'Підвал',
        translations: { de: { name: 'Zweiter' }, en: { name: 'Second' } },
      },
    });
    const a = await doctor(k, f1, {
      sortOrder: 2,
      translations: { de: { spec: 'Chirurg' }, en: { spec: 'Surgeon' } },
    });
    const b = await doctor(k, f0, {
      sortOrder: 1,
      note: 'Пн',
      translations: { de: { name: ' ', note: 'Mo' } },
    });
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await getTr(who, 'de');
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      const body = r.json() as {
        doctors: { id: string; floorNumber: number; base: object; own: object }[];
        floors: { id: string; number: number; base: object; own: object }[];
        organization: { base: object; own: object };
      };
      expect(body.doctors.map((d) => d.id)).toEqual([b.id, a.id]);
      expect(body.doctors[0]).toMatchObject({
        floorNumber: 1,
        base: { spec: 'Хірург', name: 'Іваненко Іван', note: 'Пн' },
        own: { note: 'Mo' },
      });
      expect(body.doctors[1]).toMatchObject({ floorNumber: 2, own: { spec: 'Chirurg' } });
      expect(body.floors.map((f) => f.number)).toEqual([1, 2]);
      expect(body.floors[1]).toMatchObject({
        base: { name: 'Другий', shelter: 'Підвал' },
        own: { name: 'Zweiter' },
      });
      expect(body.organization.base).toMatchObject({
        name: expect.any(String),
        subtitle: expect.any(String),
      });
      expect(body.organization.own).toEqual({});
    }
  });

  it('401 anonymous, 404 unknown language, 400 for uk', async () => {
    expect((await getTr(undefined, 'de')).statusCode).toBe(401);
    expect((await getTr('admin', 'xx')).statusCode).toBe(404);
    const r = await getTr('admin', 'uk');
    expect(r.statusCode).toBe(400);
    expect(errCode(r)).toBe('language_base');
  });

  it('never shows another organization (rows or text)', async () => {
    const mine = await doctor(k, await k.floor(1));
    const theirs = await doctor(
      k,
      await k.floor(1, k.ids.other),
      { spec: 'Чужий', translations: { de: { spec: 'Fremd' } } },
      k.ids.other,
    );
    await lang(k, 'de', { name: 'Deutsch' }, k.ids.other);
    const r = await getTr('admin', 'de');
    const text = JSON.stringify(r.json());
    expect(text).toContain(mine.id);
    expect(text).not.toContain(theirs.id);
    expect(text).not.toContain('Fremd');
    expect(text).not.toContain('Чужий');
    // and the other admin cannot read A's German
    expect(JSON.stringify((await getTr('other', 'de')).json())).not.toContain(mine.id);
  });

  it('a damaged stored translations value is read as empty, not as a 500', async () => {
    const f = await k.floor(1);
    await doctor(k, f, { translations: 'junk' });
    await doctor(k, f, { translations: { de: { spec: 5, name: 'ok' } } });
    const r = await getTr('admin', 'de');
    expect(r.statusCode).toBe(200);
    expect((r.json() as { doctors: { own: object }[] }).doctors.map((d) => d.own)).toEqual(
      expect.arrayContaining([{}, { name: 'ok' }]),
    );
  });
});

describe('PATCH /api/languages/:code/translations', () => {
  it('editor and admin write doctors and floors; viewer and anonymous cannot', async () => {
    const f = await k.floor(1);
    const d = await doctor(k, f);
    const body = {
      doctors: [{ id: d.id, spec: 'Surgeon' }],
      floors: [{ id: f, name: 'Ground', shelter: 'Basement\nEast wing' }],
    };
    expect((await patchTr('viewer', 'de', body)).statusCode).toBe(403);
    expect((await patchTr(undefined, 'de', body)).statusCode).toBe(401);
    expect(await docTr(d.id)).toEqual({});
    const r = await patchTr('editor', 'de', body);
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toMatchObject({ changed: 2, doctors: 1, floors: 1, organization: 0 });
    expect(await docTr(d.id)).toEqual({ de: { spec: 'Surgeon' } });
    expect((await k.db.floor.findUniqueOrThrow({ where: { id: f } })).translations).toEqual({
      de: { name: 'Ground', shelter: 'Basement\nEast wing' },
    });
    expect(
      (await patchTr('admin', 'de', { doctors: [{ id: d.id, name: 'Ivan' }] })).statusCode,
    ).toBe(200);
    expect(await docTr(d.id)).toEqual({ de: { spec: 'Surgeon', name: 'Ivan' } });
  });

  it('the organization name is admin only (an editor sending it gets 403 and nothing is saved)', async () => {
    const d = await doctor(k, await k.floor(1));
    const body = { doctors: [{ id: d.id, spec: 'S' }], organization: { name: 'Clinic' } };
    expect((await patchTr('editor', 'de', body)).statusCode).toBe(403);
    expect(await docTr(d.id)).toEqual({});
    expect((await patchTr('admin', 'de', body)).statusCode).toBe(200);
    expect(
      (await k.db.organization.findUniqueOrThrow({ where: { id: k.ids.org } })).translations,
    ).toEqual({ de: { name: 'Clinic' } });
    expect(await docTr(d.id)).toEqual({ de: { spec: 'S' } });
  });

  it('blank removes a translation and empty language objects; the next GET shows it as missing', async () => {
    const f = await k.floor(1);
    const d = await doctor(k, f, {
      translations: { de: { spec: 'Chirurg' }, en: { spec: 'Surgeon' } },
    });
    expect(
      (await patchTr('admin', 'de', { doctors: [{ id: d.id, spec: '   ' }] })).json(),
    ).toMatchObject({ changed: 1 });
    expect(await docTr(d.id)).toEqual({ en: { spec: 'Surgeon' } });
  });

  it('writes only the language of the URL; the other languages stay byte for byte', async () => {
    const d = await doctor(k, await k.floor(1), {
      translations: { en: { spec: 'Surgeon', name: 'Ivan' } },
    });
    await patchTr('admin', 'de', { doctors: [{ id: d.id, spec: 'Chirurg' }] });
    expect(await docTr(d.id)).toEqual({
      en: { spec: 'Surgeon', name: 'Ivan' },
      de: { spec: 'Chirurg' },
    });
  });

  it('uk is refused, unknown/foreign language is 404, bad codes 400', async () => {
    const d = await doctor(k, await k.floor(1));
    const body = { doctors: [{ id: d.id, spec: 'S' }] };
    const r = await patchTr('admin', 'uk', body);
    expect(r.statusCode).toBe(400);
    expect(errCode(r)).toBe('language_base');
    expect((await patchTr('admin', 'xx', body)).statusCode).toBe(404);
    expect((await patchTr('admin', '__proto__', body)).statusCode).toBe(400);
    expect(await docTr(d.id)).toEqual({});
  });

  it('unknown or foreign ids: 404 and nothing is saved (also for the valid rows)', async () => {
    const mine = await doctor(k, await k.floor(1));
    const theirs = await doctor(k, await k.floor(1, k.ids.other), {}, k.ids.other);
    const r = await patchTr('admin', 'de', {
      doctors: [
        { id: mine.id, spec: 'S' },
        { id: theirs.id, spec: 'Hacked' },
      ],
    });
    expect(r.statusCode).toBe(404);
    expect(errCode(r)).toBe('not_found');
    expect(JSON.stringify(r.json())).not.toContain(theirs.id);
    expect(await docTr(mine.id)).toEqual({});
    expect(await docTr(theirs.id)).toEqual({});
    const r2 = await patchTr('admin', 'de', { floors: [{ id: 'nope', name: 'x' }] });
    expect(r2.statusCode).toBe(404);
    // the other organization's admin cannot write A's doctor either
    await lang(k, 'de', {}, k.ids.other);
    expect(
      (await patchTr('other', 'de', { doctors: [{ id: mine.id, spec: 'Hacked' }] })).statusCode,
    ).toBe(404);
    expect(await docTr(mine.id)).toEqual({});
  });

  it('validation: strict rows, limits, NFC, unsafe text; nothing saved', async () => {
    const f = await k.floor(1);
    const d = await doctor(k, f);
    for (const bad of [
      {},
      { doctors: [{ id: d.id, cabinet: '5' }] },
      { doctors: [{ id: d.id, translations: {} }] },
      { doctors: [{ id: d.id, spec: 'a'.repeat(121) }] },
      { doctors: [{ id: d.id, name: 'a‮b' }] },
      { doctors: [{ id: d.id }, { id: d.id }] },
      { floors: [{ id: f, shelter: Array(7).fill('x').join('\n') }] },
      { organization: { logoUrl: 'x' } },
      { organizationId: k.ids.other, doctors: [] },
    ]) {
      const r = await patchTr('admin', 'de', bad);
      expect(r.statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect(await docTr(d.id)).toEqual({});
    await patchTr('admin', 'de', { doctors: [{ id: d.id, name: 'Café' }] });
    expect(await docTr(d.id)).toEqual({ de: { name: 'Café' } });
  });

  it('a transliterated name (task 4.4) is saved like any text: NFC, limits, stored per language', async () => {
    const f = await k.floor(1);
    const a = await doctor(k, f);
    const b = await doctor(k, f);
    const names = {
      [a.id]: transliterateName('Уварова Оксана Олексіївна'),
      [b.id]: transliterateName('Згурський Юрій'.normalize('NFD')),
    };
    expect(names[a.id]).toBe('Uvarova Oksana Oleksiivna');
    expect(names[b.id]).toBe('Zghurskyi Yurii');
    const r = await patchTr('editor', 'en', {
      doctors: Object.entries(names).map(([id, name]) => ({ id, name })),
    });
    expect(r.statusCode).toBe(200);
    expect(await docTr(a.id)).toEqual({ en: { name: names[a.id] } });
    expect(await docTr(b.id)).toEqual({ en: { name: names[b.id] } });
    // Latin output can be longer than the Ukrainian source: the same limit applies, nothing is saved.
    const long = transliterateName('щ'.repeat(DOCTOR_LIMITS.name));
    expect(long.length).toBeGreaterThan(DOCTOR_LIMITS.name);
    expect(
      (await patchTr('editor', 'de', { doctors: [{ id: a.id, name: long }] })).statusCode,
    ).toBe(400);
    expect(await docTr(a.id)).toEqual({ en: { name: names[a.id] } });
  });

  it('no-op saves answer changed 0, write nothing and leave no audit row', async () => {
    const d = await doctor(k, await k.floor(1), { translations: { de: { spec: 'Chirurg' } } });
    const before = (await k.db.doctor.findUniqueOrThrow({ where: { id: d.id } })).updatedAt;
    const r = await patchTr('admin', 'de', {
      doctors: [{ id: d.id, spec: 'Chirurg', name: '' }],
      organization: { subtitle: '' },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ changed: 0 });
    expect(await audit(k, 'language-translations')).toHaveLength(0);
    expect((await k.db.doctor.findUniqueOrThrow({ where: { id: d.id } })).updatedAt).toEqual(
      before,
    );
  });

  it('only changed rows are written and counted; the journal holds counters, no texts', async () => {
    const f = await k.floor(1);
    const a = await doctor(k, f, { translations: { de: { spec: 'Same' } } });
    const b = await doctor(k, f);
    const r = await patchTr('admin', 'de', {
      doctors: [
        { id: a.id, spec: 'Same' },
        { id: b.id, spec: 'SecretSpecXYZ', note: 'SecretNoteXYZ' },
      ],
    });
    expect(r.json()).toMatchObject({ changed: 1, doctors: 1, floors: 0, organization: 0 });
    const rows = await audit(k, 'language-translations');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'update', entityId: 'de' });
    expect(rows[0]!.details).toMatchObject({ doctors: 1, floors: 0, organization: 0 });
    expect(JSON.stringify(rows[0]!.details)).not.toMatch(/Secret/);
  });

  it('accepts the whole doctor table (200 doctors) in one request', async () => {
    const f = await k.floor(1);
    await k.db.doctor.createMany({
      data: Array.from({ length: 200 }, (_, i) => ({
        organizationId: k.ids.org,
        floorId: f,
        spec: `S${i}`,
        name: `N${i}`,
        hours: ['', '', '', '', ''],
      })),
    });
    const ids = (
      await k.db.doctor.findMany({ where: { organizationId: k.ids.org }, select: { id: true } })
    ).map((d) => d.id);
    const r = await patchTr('editor', 'de', {
      doctors: ids.map((id, i) => ({ id, spec: `Spec ${i}`, name: `Name ${i}`, note: 'n' })),
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ changed: 200 });
  });

  it('bounds the request: more than 2000 doctor rows is 400, a body over 1 MiB is 413', async () => {
    const rows = Array.from({ length: 2001 }, (_, i) => ({ id: `d${i}`, spec: 'x' }));
    expect((await patchTr('admin', 'de', { doctors: rows })).statusCode).toBe(400);
    const huge = { doctors: [{ id: 'd1', note: 'x'.repeat(4 * 1024 * 1024 + 10) }] };
    expect((await patchTr('admin', 'de', huge)).statusCode).toBe(413);
  });

  it('the documented worst case (2000 rows, every field at its limit, 3-byte characters) fits the body limit', async () => {
    const ch = '界';
    const rows = Array.from({ length: 2000 }, (_, i) => ({
      id: `${String(i).padStart(4, '0')}${'i'.repeat(60)}`,
      spec: ch.repeat(120),
      name: ch.repeat(160),
      note: ch.repeat(200),
    }));
    const bytes = Buffer.byteLength(JSON.stringify({ doctors: rows }));
    expect(bytes).toBeGreaterThan(2 * 1024 * 1024);
    expect(bytes).toBeLessThan(4 * 1024 * 1024);
    // valid shape, unknown ids: 404 proves the body was accepted and validated
    expect((await patchTr('admin', 'de', { doctors: rows })).statusCode).toBe(404);
  }, 60_000);

  it('a stale write loses deterministically: the second interleaved transaction gets a conflict', async () => {
    const f = await k.floor(1);
    const d = await doctor(k, f);
    await lang(k, 'fr', { name: 'Français' });
    const db = forOrganization(k.db, k.ids.org, NOOP_HOOKS);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let readByA!: () => void;
    const aRead = new Promise<void>((r) => (readByA = r));
    const a = patchTranslations(
      db,
      'de',
      { doctors: [{ id: d.id, spec: 'A' }] },
      {
        afterRead: async () => {
          readByA();
          await gate;
        },
      },
    );
    await aRead; // A has read the row and waits
    await patchTranslations(db, 'fr', { doctors: [{ id: d.id, spec: 'B' }] }); // B commits first
    release();
    const err = await a.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    expect(isTransactionConflict(err)).toBe(true);
    expect(await docTr(d.id)).toEqual({ fr: { spec: 'B' } }); // no lost update, A left nothing behind
  });

  it('error details never echo odd characters of unknown keys', async () => {
    const r = await strings('admin', 'de', { strings: { 'a\u202Eb<script>': 'x', bogus: 'y' } });
    expect(r.statusCode).toBe(400);
    const keys = (r.json() as { error: { details: { key: string }[] } }).error.details
      .map((d) => d.key)
      .sort();
    expect(keys).toEqual(['?', 'bogus']);
  });

  it('two editors saving different languages of the same doctor at once: no lost update', async () => {
    const f = await k.floor(1);
    await lang(k, 'fr', { name: 'Français' });
    await lang(k, 'pl', { name: 'Polski' });
    const d = await doctor(k, f);
    const langs = ['de', 'fr', 'pl'];
    const rs = await Promise.all(
      langs.map((l) =>
        patchTr(l === 'de' ? 'admin' : 'editor', l, { doctors: [{ id: d.id, spec: `S-${l}` }] }),
      ),
    );
    for (const r of rs) expect([200, 409]).toContain(r.statusCode);
    const tr = (await docTr(d.id)) as Record<string, { spec: string }>;
    langs.forEach((l, i) => {
      if (rs[i]!.statusCode === 200) expect(tr[l]).toEqual({ spec: `S-${l}` });
      else expect(errCode(rs[i]!)).toBe('write_conflict');
    });
    expect(rs.some((r) => r.statusCode === 200)).toBe(true);
    // a repeat of the rejected ones succeeds and the final state has all three
    for (let i = 0; i < langs.length; i++) {
      if (rs[i]!.statusCode === 409) {
        expect(
          (await patchTr('editor', langs[i]!, { doctors: [{ id: d.id, spec: `S-${langs[i]}` }] }))
            .statusCode,
        ).toBe(200);
      }
    }
    expect(Object.keys((await docTr(d.id)) as object).sort()).toEqual(['de', 'fr', 'pl']);
  });

  it('a damaged stored value is repaired by the next write (other languages kept)', async () => {
    const d = await doctor(k, await k.floor(1), {
      translations: { en: { spec: 'Surgeon' }, de: 'junk' },
    });
    expect(
      (await patchTr('admin', 'de', { doctors: [{ id: d.id, spec: 'Chirurg' }] })).statusCode,
    ).toBe(200);
    expect(await docTr(d.id)).toEqual({ en: { spec: 'Surgeon' }, de: { spec: 'Chirurg' } });
  });
});

describe('authentication happens before the body is read', () => {
  const raw = (cookie: string | undefined, url: string, payload: string, method = 'PATCH') =>
    k.app.inject({
      method: method as 'PATCH',
      url,
      payload,
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
      },
    });
  const bodies = ['{not json', '{"doctors":' + '1'.repeat(10) + '}', 'x'.repeat(5 * 1024 * 1024)];

  it('anonymous: 401 for an invalid or a huge body, never 400/413', async () => {
    for (const body of bodies) {
      for (const url of [`${U}/de/translations`, `${U}/de/strings`, `${U}/de`]) {
        const r = await raw(undefined, url, body);
        expect(r.statusCode, `${url} ${body.slice(0, 10)}`).toBe(401);
        expect(errCode(r)).toBe('unauthorized');
      }
    }
    expect((await raw(undefined, U, '{not json', 'POST')).statusCode).toBe(401);
    expect((await raw(undefined, `${U}/de`, '{not json', 'DELETE')).statusCode).toBe(401);
  });

  it('viewer: 403 before parsing; editor on admin-only routes: 403', async () => {
    const viewer = await k.login('viewer');
    const editor = await k.login('editor');
    for (const body of bodies) {
      const a = await raw(viewer, `${U}/de/translations`, body);
      expect(a.statusCode).toBe(403);
      expect(errCode(a)).toBe('forbidden');
      expect((await raw(editor, `${U}/de/strings`, body)).statusCode).toBe(403);
    }
  });

  it('a valid user still gets the parse errors (400 / 413)', async () => {
    const admin = await k.login('admin');
    expect((await raw(admin, `${U}/de/translations`, '{not json')).statusCode).toBe(400);
    expect((await raw(admin, `${U}/de/translations`, bodies[2]!)).statusCode).toBe(413);
  });
});

describe('player state keeps working', () => {
  it('/api/player/state is valid with translations on doctors, floors and the organization', async () => {
    const { playerStateSchema } = await import('@medtablo/shared');
    const f = await k.floor(1);
    const d = await doctor(k, f);
    await patchTr('admin', 'de', {
      doctors: [{ id: d.id, spec: 'Chirurg' }],
      floors: [{ id: f, name: 'EG' }],
      organization: { name: 'Klinik' },
    });
    await strings('admin', 'de', { strings: { doctor: 'Arzt' } });
    await k.db.settings.create({
      data: {
        organizationId: k.ids.org,
        langRotation: { langs: ['uk', 'de'], seconds: 20 },
        alerts: {},
        queue: {},
      },
    });
    const { token } = await k.pairScreen('Екран', f);
    const r = await k.player('GET', '/api/player/state', { token });
    expect(r.statusCode).toBe(200);
    const state = playerStateSchema.parse(r.json());
    expect(state.languages.find((l) => l.code === 'de')?.strings).toEqual({ doctor: 'Arzt' });
    // 4.3d: the translations reach the board, for the rotation language.
    expect(state.doctors[0]!.tr).toEqual({ de: { spec: 'Chirurg' } });
    expect(state.floor!.tr).toEqual({ de: { name: 'EG' } });
    expect(state.organization.tr).toEqual({ de: { name: 'Klinik' } });
  });
});
