import { playerStateSchema } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { errCode, makeKit, type Kit } from '../screens/test-kit.js';

let k: Kit;
const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const wipe = async () => {
  await k.db.settings.deleteMany({ where: orgs() });
  await k.db.language.deleteMany({ where: orgs() });
};
beforeAll(async () => {
  k = await makeKit({ prefix: 'lrot' });
}, 600_000);
beforeEach(async () => {
  await wipe();
  await k.reset();
});
afterAll(async () => {
  await wipe();
  await k.close();
});

const URL = '/api/settings/lang-rotation';
const lang = (code: string, extra: Record<string, unknown> = {}, org = k.ids.org) =>
  k.db.language.create({ data: { organizationId: org, code, name: `N-${code}`, ...extra } });
const put = (who: string | undefined, payload: unknown) => k.call('PUT', URL, who, payload);
const stored = (org = k.ids.org) => k.db.settings.findUnique({ where: { organizationId: org } });
const auditRows = () =>
  k.db.auditLog.findMany({ where: { organizationId: k.ids.org, entity: 'lang-rotation' } });

describe('GET /api/settings/lang-rotation', () => {
  it('needs a session', async () => {
    expect((await k.call('GET', URL)).statusCode).toBe(401);
  });

  it('every role reads the default (uk + en every 15 s), uncached, with the choice of languages', async () => {
    await lang('en', { name: 'English' });
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', URL, who);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.json()).toEqual({
        langs: ['uk', 'en'],
        seconds: 15,
        nightReload: true,
        boardView: null,
        available: [
          { code: 'uk', name: 'Українська' },
          { code: 'en', name: 'English' },
        ],
      });
    }
  });

  it('offers uk first (even without a row), enabled languages only, own organization only', async () => {
    await lang('de', { name: 'Deutsch' });
    await lang('fr', { name: 'Français', enabled: false });
    await lang('pl', { name: 'Polski' }, k.ids.other);
    const r = (await k.call('GET', URL, 'viewer')).json() as { available: { code: string }[] };
    expect(r.available.map((l) => l.code)).toEqual(['uk', 'de']);
  });

  it('hides chosen languages that were disabled or removed since', async () => {
    await lang('en', { name: 'English', enabled: false });
    await k.db.settings.create({
      data: {
        organizationId: k.ids.org,
        langRotation: { langs: ['en', 'de', 'uk'], seconds: 30 },
        alerts: {},
        queue: {},
      },
    });
    expect((await k.call('GET', URL, 'admin')).json()).toMatchObject({
      langs: ['uk'],
      seconds: 30,
    });
  });

  it('a damaged stored value is read as the default, not as a 500', async () => {
    await lang('en', { name: 'English' });
    await k.db.settings.create({
      data: {
        organizationId: k.ids.org,
        langRotation: { langs: 'x', seconds: 3 },
        alerts: {},
        queue: {},
      },
    });
    const r = await k.call('GET', URL, 'admin');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ langs: ['uk', 'en'], seconds: 15 });
  });
});

describe('PUT /api/settings/lang-rotation', () => {
  it('admin saves; the next GET and the stored row agree; the answer is the same shape as GET', async () => {
    await lang('en', { name: 'English' });
    await lang('de', { name: 'Deutsch' });
    const r = await put('admin', { langs: ['de', 'uk', 'en'], seconds: 45 });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toMatchObject({ langs: ['de', 'uk', 'en'], seconds: 45 });
    expect((await k.call('GET', URL, 'viewer')).json()).toMatchObject({
      langs: ['de', 'uk', 'en'],
      seconds: 45,
    });
    expect((await stored())!.langRotation).toEqual({ langs: ['de', 'uk', 'en'], seconds: 45 });
  });

  it('accepts uk although the organization has no uk row; the bounds 10 and 60 pass', async () => {
    expect((await put('admin', { langs: ['uk'], seconds: 10 })).statusCode).toBe(200);
    expect((await put('admin', { langs: ['uk'], seconds: 60 })).statusCode).toBe(200);
  });

  it('editor, viewer and anonymous cannot write', async () => {
    expect((await put('editor', { langs: ['uk'], seconds: 20 })).statusCode).toBe(403);
    expect((await put('viewer', { langs: ['uk'], seconds: 20 })).statusCode).toBe(403);
    expect((await put(undefined, { langs: ['uk'], seconds: 20 })).statusCode).toBe(401);
    expect(await stored()).toBeNull();
  });

  it('rejects invalid bodies (bounds, empty, duplicates, extra keys)', async () => {
    await lang('en', { name: 'English' });
    for (const bad of [
      { langs: ['uk'], seconds: 9 },
      { langs: ['uk'], seconds: 61 },
      { langs: ['uk'], seconds: 15.5 },
      { langs: ['uk'], seconds: '15' },
      { langs: [], seconds: 15 },
      { langs: ['uk', 'uk'], seconds: 15 },
      { langs: ['uk', 'EN'], seconds: 15 },
      { langs: ['uk'], seconds: 15, organizationId: k.ids.other },
      { langs: ['uk'], seconds: 15, available: [] },
      { langs: ['uk'] },
      { seconds: 15 },
      {},
    ]) {
      const r = await put('admin', bad);
      expect(r.statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect(await stored()).toBeNull();
  });

  it('rejects unknown and foreign-organization languages', async () => {
    await lang('pl', { name: 'Polski' }, k.ids.other);
    for (const code of ['xx', 'pl']) {
      const r = await put('admin', { langs: ['uk', code], seconds: 15 });
      expect(r.statusCode, code).toBe(400);
      expect(errCode(r)).toBe('language_unavailable');
    }
    expect(await stored()).toBeNull();
    expect(await auditRows()).toHaveLength(0);
    expect((await k.db.language.findFirst({ where: { code: 'pl' } }))!.enabled).toBe(true);
  });

  it('a disabled language in the body is enabled and shown in one transaction (task 4.3b)', async () => {
    await lang('fr', { name: 'Français', enabled: false });
    const r = await put('admin', { langs: ['uk', 'fr'], seconds: 15 });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ langs: ['uk', 'fr'] });
    expect(r.json().available.map((l: { code: string }) => l.code)).toContain('fr');
    const row = await k.db.language.findFirst({
      where: { organizationId: k.ids.org, code: 'fr' },
    });
    expect(row!.enabled).toBe(true);
    expect((await stored())!.langRotation).toEqual({ langs: ['uk', 'fr'], seconds: 15 });
    const rows = await auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.details).toMatchObject({ enabled: ['fr'] });
  });

  it('enabling a language already in the stored rotation is a change even with the same body', async () => {
    await lang('fr', { name: 'Français' });
    await put('admin', { langs: ['uk', 'fr'], seconds: 20 });
    await k.db.language.updateMany({ where: { code: 'fr' }, data: { enabled: false } });
    const before = (await auditRows()).length;
    const r = await put('admin', { langs: ['uk', 'fr'], seconds: 20 });
    expect(r.json()).toMatchObject({ langs: ['uk', 'fr'] });
    expect((await k.db.language.findFirst({ where: { code: 'fr' } }))!.enabled).toBe(true);
    expect(await auditRows()).toHaveLength(before + 1);
  });

  it('a refused body leaves both the rotation and the enabled flags unchanged', async () => {
    await lang('fr', { name: 'Français', enabled: false });
    const r = await put('admin', { langs: ['fr', 'xx'], seconds: 15 });
    expect(r.statusCode).toBe(400);
    expect((await k.db.language.findFirst({ where: { code: 'fr' } }))!.enabled).toBe(false);
    expect(await stored()).toBeNull();
    expect(await auditRows()).toHaveLength(0);
  });

  it('a failed write after the enable rolls the enable back', async () => {
    await lang('fr', { name: 'Français', enabled: false });
    // The Settings row exists but the write is made to fail inside the transaction.
    expect((await put('admin', { langs: ['uk'], seconds: 20 })).statusCode).toBe(200);
    const journaled = (await auditRows()).length;
    await k.db.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION lrot_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$ LANGUAGE plpgsql`,
    );
    await k.db.$executeRawUnsafe(
      `CREATE TRIGGER lrot_fail BEFORE UPDATE ON "Settings" FOR EACH ROW EXECUTE FUNCTION lrot_fail()`,
    );
    try {
      const r = await put('admin', { langs: ['uk', 'fr'], seconds: 15 });
      expect(r.statusCode).toBe(500);
    } finally {
      await k.db.$executeRawUnsafe(`DROP TRIGGER lrot_fail ON "Settings"`);
      await k.db.$executeRawUnsafe(`DROP FUNCTION lrot_fail()`);
    }
    expect((await k.db.language.findFirst({ where: { code: 'fr' } }))!.enabled).toBe(false);
    expect((await stored())!.langRotation).toEqual({ langs: ['uk'], seconds: 20 });
    expect(await auditRows()).toHaveLength(journaled);
  });

  it('journals who changed what: old and new values', async () => {
    await lang('en', { name: 'English' });
    await put('admin', { langs: ['en'], seconds: 30 });
    const rows = await auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor).toContain('lrot-admin');
    expect(rows[0]!.details).toMatchObject({
      langs: { from: ['uk', 'en'], to: ['en'] },
      seconds: { from: 15, to: 30 },
    });
  });

  it('saving the same values writes nothing: no row, no updatedAt bump, no journal row', async () => {
    await lang('en', { name: 'English' });
    expect((await put('admin', { langs: ['uk', 'en'], seconds: 15 })).statusCode).toBe(200);
    expect(await stored()).toBeNull(); // equal to the default: nothing to store
    await put('admin', { langs: ['en', 'uk'], seconds: 20 });
    const before = (await stored())!;
    const again = await put('admin', { langs: ['en', 'uk'], seconds: 20 });
    expect(again.statusCode).toBe(200);
    expect((await stored())!.updatedAt).toEqual(before.updatedAt);
    expect(await auditRows()).toHaveLength(1);
  });

  it('two parallel first writes both succeed and leave exactly one Settings row', async () => {
    await lang('en', { name: 'English' });
    for (let round = 0; round < 3; round++) {
      await k.db.settings.deleteMany({ where: { organizationId: k.ids.org } });
      const [a, b] = await Promise.all([
        put('admin', { langs: ['en'], seconds: 30 }),
        put('admin2', { langs: ['uk'], seconds: 40 }),
      ]);
      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      expect(await k.db.settings.count({ where: { organizationId: k.ids.org } })).toBe(1);
      const now = (await stored())!.langRotation as { seconds: number };
      expect([30, 40]).toContain(now.seconds);
    }
  });

  it('a different order is a change', async () => {
    await lang('en', { name: 'English' });
    await put('admin', { langs: ['uk', 'en'], seconds: 20 });
    await put('admin', { langs: ['en', 'uk'], seconds: 20 });
    expect(await auditRows()).toHaveLength(2);
  });

  it('keeps the other settings sections untouched', async () => {
    await k.db.settings.create({
      data: {
        organizationId: k.ids.org,
        langRotation: { langs: ['uk'], seconds: 15 },
        alerts: { oblast: 7 },
        queue: { url: 'x' },
      },
    });
    await put('admin', { langs: ['uk'], seconds: 25 });
    const row = (await stored())!;
    expect(row.alerts).toEqual({ oblast: 7 });
    expect(row.queue).toEqual({ url: 'x' });
  });

  it('writes only the own organization', async () => {
    await put('admin', { langs: ['uk'], seconds: 25 });
    expect(await stored(k.ids.other)).toBeNull();
    expect((await k.call('GET', URL, 'other')).json()).toMatchObject({ seconds: 15 });
  });

  it('a rejected write leaves no journal row', async () => {
    await put('viewer', { langs: ['uk'], seconds: 20 });
    await put('admin', { langs: ['uk'], seconds: 5 });
    expect(await auditRows()).toHaveLength(0);
  });
});

describe('language rotation in the player state', () => {
  const read = async (token: string) =>
    playerStateSchema.parse((await k.player('GET', '/api/player/state', { token })).json());

  it('carries the default rotation: uk and en, 15 s', async () => {
    await lang('en', { name: 'English' });
    const s = await k.pairScreen('Т');
    const body = await read(s.token);
    expect(body.langRotation).toEqual({ langs: ['uk', 'en'], seconds: 15 });
    expect(body.languages.map((l) => l.code)).toEqual(['uk', 'en']);
  });

  it('reaches the screen on the next read, in the chosen order, and only rotated languages are sent', async () => {
    await lang('en', { name: 'English' });
    await lang('de', { name: 'Deutsch' });
    await lang('pl', { name: 'Polski' });
    const s = await k.pairScreen('Т');
    await put('admin', { langs: ['de', 'en'], seconds: 40 });
    const body = await read(s.token);
    expect(body.langRotation).toEqual({ langs: ['de', 'en'], seconds: 40 });
    // uk stays as data (fallback of every missing string) though it is not shown; pl is not sent.
    expect(body.languages.map((l) => l.code)).toEqual(['uk', 'de', 'en']);
  });

  it('a screen can show a single non-Ukrainian language', async () => {
    await lang('en', { name: 'English' });
    const s = await k.pairScreen('Т');
    await put('admin', { langs: ['en'], seconds: 10 });
    const body = await read(s.token);
    expect(body.langRotation.langs).toEqual(['en']);
    expect(body.languages[0]!.code).toBe('uk');
  });

  it('a language disabled after the choice drops out of the rotation', async () => {
    await lang('en', { name: 'English' });
    await lang('de', { name: 'Deutsch' });
    const s = await k.pairScreen('Т');
    await put('admin', { langs: ['uk', 'de'], seconds: 15 });
    await k.db.language.updateMany({
      where: { organizationId: k.ids.org, code: 'de' },
      data: { enabled: false },
    });
    const body = await read(s.token);
    expect(body.langRotation.langs).toEqual(['uk']);
    expect(body.languages.map((l) => l.code)).toEqual(['uk']);
  });

  it('another organization does not see this choice', async () => {
    await lang('en', { name: 'English' });
    await lang('en', { name: 'English' }, k.ids.other);
    const mine = await k.pairScreen('Т');
    await put('admin', { langs: ['en'], seconds: 50 });
    await k.call('PUT', URL, 'other', { langs: ['uk'], seconds: 12 });
    expect((await read(mine.token)).langRotation).toEqual({ langs: ['en'], seconds: 50 });
  });

  it('no Settings row and a damaged one both give the default, never a failed state', async () => {
    const s = await k.pairScreen('Т');
    expect((await read(s.token)).langRotation).toEqual({ langs: ['uk'], seconds: 15 });
    await k.db.settings.create({
      data: { organizationId: k.ids.org, langRotation: 'garbage', alerts: {}, queue: {} },
    });
    expect((await read(s.token)).langRotation.seconds).toBe(15);
  });
});
