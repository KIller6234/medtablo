import { playerStateSchema } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';

let k: Kit;
const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const wipe = async () => {
  await k.db.settings.deleteMany({ where: orgs() });
  await k.db.language.deleteMany({ where: orgs() });
};
beforeAll(async () => {
  k = await makeKit({ prefix: 'bview' });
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
const body = (rowsPerPage: unknown, pageSeconds: unknown) => ({
  boardView: { rowsPerPage, pageSeconds },
});
const put = (who: string | undefined, payload: unknown) => k.call('PUT', URL, who, payload);
const stored = (org = k.ids.org) => k.db.settings.findUnique({ where: { organizationId: org } });
const audit = () =>
  k.db.auditLog.findMany({ where: { organizationId: k.ids.org, entity: 'board-view' } });

describe('board view: rows per page and flip period (R1.7)', () => {
  it('is null (not set) for every role until saved', async () => {
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', URL, who);
      expect(r.json().boardView, who).toBeNull();
    }
  });

  it('admin saves it; the rotation, ticker and night switch stay; it is journaled', async () => {
    await k.db.settings.create({
      data: {
        organizationId: k.ids.org,
        langRotation: { langs: ['uk'], seconds: 30, ticker: { enabled: true }, nightReload: false },
        alerts: { oblast: 7 },
        queue: {},
      },
    });
    const r = await put('admin', body(12, 25));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      boardView: { rowsPerPage: 12, pageSeconds: 25 },
      langs: ['uk'],
      seconds: 30,
      nightReload: false,
    });
    expect((await stored())!.langRotation).toEqual({
      langs: ['uk'],
      seconds: 30,
      ticker: { enabled: true },
      nightReload: false,
      boardView: { rowsPerPage: 12, pageSeconds: 25 },
    });
    expect((await audit()).length).toBe(1);
  });

  it('null clears it back to "not set"; the other keys stay', async () => {
    await put('admin', body(9, 20));
    await put('admin', { langs: ['uk'], seconds: 30 });
    expect((await put('admin', { boardView: null })).json().boardView).toBeNull();
    const lr = (await stored())!.langRotation as Record<string, unknown>;
    expect(lr).not.toHaveProperty('boardView');
    expect(lr).toMatchObject({ langs: ['uk'], seconds: 30 });
    expect((await put('admin', { boardView: null })).statusCode).toBe(200);
    expect((await put('editor', { boardView: null })).statusCode).toBe(403);
  });

  it('a rotation save and a night switch keep it', async () => {
    await put('admin', body(4, 40));
    await put('admin', { langs: ['uk'], seconds: 20 });
    await put('admin', { nightReload: false });
    expect((await k.call('GET', URL, 'admin')).json().boardView).toEqual({
      rowsPerPage: 4,
      pageSeconds: 40,
    });
  });

  it('an explicit 7 / 10 is stored and journaled; saving the same values again writes nothing', async () => {
    expect((await put('admin', body(7, 10))).statusCode).toBe(200);
    expect((await stored())!.langRotation).toMatchObject({
      boardView: { rowsPerPage: 7, pageSeconds: 10 },
    });
    expect((await k.call('GET', URL, 'viewer')).json().boardView).toEqual({
      rowsPerPage: 7,
      pageSeconds: 10,
    });
    await k.app.auditIdle();
    expect(await audit()).toHaveLength(1);
    expect((await put('admin', body(7, 10))).statusCode).toBe(200);
    await k.app.auditIdle();
    expect(await audit()).toHaveLength(1);
  });

  it('editor, viewer and a stranger cannot change it; bad bodies are 400 and store nothing', async () => {
    expect((await put('editor', body(9, 20))).statusCode).toBe(403);
    expect((await put('viewer', body(9, 20))).statusCode).toBe(403);
    expect((await put(undefined, body(9, 20))).statusCode).toBe(401);
    for (const bad of [
      body(2, 10),
      body(16, 10),
      body(7, 4),
      body(7, 61),
      body('7', 10),
      body(7.5, 10),
    ])
      expect((await put('admin', bad)).statusCode, JSON.stringify(bad)).toBe(400);
    expect(await stored()).toBeNull();
  });

  it('does not touch another organization', async () => {
    await put('admin', body(9, 20));
    expect(await stored(k.ids.other)).toBeNull();
  });

  it('reaches the screen whenever it was saved, even 7 / 10', async () => {
    const s = await k.pairScreen('Т');
    const read = async () =>
      playerStateSchema.parse(
        (await k.player('GET', '/api/player/state', { token: s.token })).json(),
      );
    expect((await read()).boardView).toBeUndefined();
    await put('admin', body(10, 30));
    expect((await read()).boardView).toEqual({ rowsPerPage: 10, pageSeconds: 30 });
    await put('admin', body(7, 10));
    expect((await read()).boardView).toEqual({ rowsPerPage: 7, pageSeconds: 10 });
  });
});
