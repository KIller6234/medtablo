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
  k = await makeKit({ prefix: 'nrel' });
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
const put = (who: string | undefined, payload: unknown) => k.call('PUT', URL, who, payload);
const stored = (org = k.ids.org) => k.db.settings.findUnique({ where: { organizationId: org } });
const audit = () =>
  k.db.auditLog.findMany({
    where: { organizationId: k.ids.org, entity: 'night-reload' },
  });

describe('nightly board reload switch (R1.8b)', () => {
  it('is ON by default for every role', async () => {
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', URL, who);
      expect(r.json().nightReload, who).toBe(true);
    }
  });

  it('admin switches it off and on; the rotation and other keys stay', async () => {
    await k.db.settings.create({
      data: {
        organizationId: k.ids.org,
        langRotation: { langs: ['uk'], seconds: 30, ticker: { enabled: true } },
        alerts: { oblast: 7 },
        queue: {},
      },
    });
    const off = await put('admin', { nightReload: false });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ nightReload: false, langs: ['uk'], seconds: 30 });
    expect((await stored())!.langRotation).toEqual({
      langs: ['uk'],
      seconds: 30,
      ticker: { enabled: true },
      nightReload: false,
    });
    expect((await k.call('GET', URL, 'viewer')).json().nightReload).toBe(false);
    const on = await put('admin', { nightReload: true });
    expect(on.json().nightReload).toBe(true);
    expect((await audit()).length).toBe(2);
  });

  it('the rotation save keeps the switch', async () => {
    await put('admin', { nightReload: false });
    await put('admin', { langs: ['uk'], seconds: 20 });
    expect((await k.call('GET', URL, 'admin')).json().nightReload).toBe(false);
  });

  it('saving the same value writes and journals nothing', async () => {
    expect((await put('admin', { nightReload: true })).statusCode).toBe(200);
    expect(await audit()).toHaveLength(0);
  });

  it('editor and viewer cannot change it, a bad body is 400, nothing is stored', async () => {
    expect((await put('editor', { nightReload: false })).statusCode).toBe(403);
    expect((await put('viewer', { nightReload: false })).statusCode).toBe(403);
    expect((await put(undefined, { nightReload: false })).statusCode).toBe(401);
    for (const bad of [
      { nightReload: 'no' },
      { nightReload: null },
      { nightReload: false, seconds: 15 },
    ]) {
      expect((await put('admin', bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect(await stored()).toBeNull();
  });

  it('does not touch another organization', async () => {
    await put('admin', { nightReload: false });
    expect(await stored(k.ids.other)).toBeNull();
  });

  it('reaches the screen only as false; by default the key is absent', async () => {
    const s = await k.pairScreen('Т');
    const read = async () =>
      playerStateSchema.parse(
        (await k.player('GET', '/api/player/state', { token: s.token })).json(),
      );
    expect((await read()).nightReload).toBeUndefined();
    await put('admin', { nightReload: false });
    expect((await read()).nightReload).toBe(false);
    await put('admin', { nightReload: true });
    expect((await read()).nightReload).toBeUndefined();
  });
});
