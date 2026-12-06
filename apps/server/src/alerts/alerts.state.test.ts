// 6.1 integration: the alert block in /api/player/state, cache invalidation and the realtime
// notification when the level changes, tenant isolation, no token.
import type { PlayerState } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';
import { createRequestBudget } from './budget.js';
import { QUIET, startFakeUpstream, type FakeUpstream } from './fake-upstream.js';
import { createAlertsClient } from './upstream.js';

const KHARKIV = 21;
const LVIV = 13;
const red = (i: number) =>
  QUIET.split('')
    .map((c, k) => (k === i ? 'R' : c))
    .join('');

let k: Kit;
let up: FakeUpstream;
const published: string[] = [];
beforeAll(async () => {
  up = await startFakeUpstream();
  k = await makeKit({
    prefix: 'alerts-state',
    app: {
      alerts: {
        client: createAlertsClient({ baseUrl: up.url, token: up.state.token, timeoutMs: 300 }),
        autoStart: false,
        budget: createRequestBudget({ max: 100_000 }),
      },
      realtime: {
        debounceMs: 5,
        maxWaitMs: 20,
        publish: (org: string) => void published.push(org),
      },
    },
  });
}, 600_000);
const wipe = async () => {
  await k.db.doctor.deleteMany({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } });
  await k.db.settings.deleteMany({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } });
};
afterAll(async () => {
  await wipe();
  await k.close();
  await up.close();
});
beforeEach(async () => {
  await wipe();
  await k.reset();
  up.state.mode = 'ok';
  up.state.oblasts = QUIET;
  up.state.lastModified = null;
  published.length = 0;
  k.app.stateCache.clear();
  await k.app.alerts.start({ loop: false }); // reload configs
});

const setAlerts = async (org: string, alerts: object) => {
  await k.db.settings.upsert({
    where: { organizationId: org },
    update: { alerts },
    create: { organizationId: org, langRotation: {}, alerts, queue: {} },
  });
  k.app.changes.versions.bump(org);
  await k.app.alerts.reload(org);
};
const state = async (token: string, etag?: string) =>
  k.player('GET', '/api/player/state', { token, headers: etag ? { 'if-none-match': etag } : {} });
const alertOf = (r: { json(): unknown }) => (r.json() as PlayerState).alert!;
const settle = () => new Promise((r) => setTimeout(r, 60));

describe('alert block in the player state', () => {
  it('is present even without configuration (no data), and is part of the schema', async () => {
    const s = await k.pairScreen('A');
    const r = await state(s.token);
    expect(r.statusCode).toBe(200);
    expect(alertOf(r)).toMatchObject({
      level: 'none',
      data: false,
      oblast: null,
      map: null,
      source: 'api',
    });
  });

  it('a level change gives a fresh 200 (not 304), bumps the version and notifies the sockets', async () => {
    await setAlerts(k.ids.org, { oblast: KHARKIV, partialAsYellow: true, siren: true });
    const s = await k.pairScreen('A');
    await k.app.alerts.runCycle(); // quiet map: data arrives
    const first = await state(s.token);
    expect(alertOf(first)).toMatchObject({ level: 'none', data: true });
    const etag = first.headers.etag as string;
    expect((await state(s.token, etag)).statusCode).toBe(304);

    const v = k.app.changes.versions.get(k.ids.org);
    published.length = 0;
    up.state.oblasts = red(KHARKIV);
    await k.app.alerts.runCycle();
    expect(k.app.changes.versions.get(k.ids.org)).toBeGreaterThan(v);
    await settle();
    expect(published).toContain(k.ids.org); // the WebSocket layer is told

    const next = await state(s.token, etag);
    expect(next.statusCode, 'a stale 304 would hide a real alert').toBe(200);
    expect(next.headers.etag).not.toBe(etag);
    expect(alertOf(next)).toMatchObject({
      level: 'red',
      source: 'api',
      data: true,
      oblast: KHARKIV,
    });
    expect(alertOf(next).map).toBe(red(KHARKIV));
    // unchanged data: nothing to tell, the board keeps its 304
    const etag2 = next.headers.etag as string;
    await k.app.alerts.runCycle();
    expect((await state(s.token, etag2)).statusCode).toBe(304);
  });

  it('only the organizations of the region are touched; the other tenant keeps its 304', async () => {
    await setAlerts(k.ids.org, { oblast: KHARKIV });
    await setAlerts(k.ids.other, { oblast: LVIV });
    const mine = await k.pairScreen('mine');
    await k.app.alerts.runCycle();
    const first = await state(mine.token);
    const etag = first.headers.etag as string;
    const otherVersion = k.app.changes.versions.get(k.ids.other);
    const myVersion = k.app.changes.versions.get(k.ids.org);
    up.state.oblasts = red(LVIV); // the OTHER organization's region
    await k.app.alerts.runCycle();
    // the other organization's level changed: it is told at once ...
    expect(k.app.changes.versions.get(k.ids.other)).toBeGreaterThan(otherVersion);
    // ... mine only has a map change, which is coalesced (at most once a minute): 304, no push
    expect(k.app.changes.versions.get(k.ids.org)).toBe(myVersion);
    expect((await state(mine.token, etag)).statusCode).toBe(304);
  });

  it('test mode: source test, then clear, shows in the state with a fresh etag each time', async () => {
    await setAlerts(k.ids.org, { oblast: KHARKIV, siren: false });
    const s = await k.pairScreen('A');
    const first = await state(s.token);
    await k.app.alerts.setTest(k.ids.org, 'yellow', { actor: 'admin' });
    const during = await state(s.token, first.headers.etag as string);
    expect(during.statusCode).toBe(200);
    expect(alertOf(during)).toMatchObject({ level: 'yellow', source: 'test', siren: false });
    await k.app.alerts.setTest(k.ids.org, null, { actor: 'admin' });
    const after = await state(s.token, during.headers.etag as string);
    expect(alertOf(after)).toMatchObject({ level: 'none' });
    expect(alertOf(after).clearedAt).not.toBeNull();
  });

  it('settings change (via reload) is visible at once', async () => {
    const s = await k.pairScreen('A');
    up.state.oblasts = red(LVIV);
    await setAlerts(k.ids.org, { oblast: KHARKIV });
    await k.app.alerts.runCycle();
    expect(alertOf(await state(s.token)).level).toBe('none');
    await setAlerts(k.ids.org, { oblast: LVIV });
    expect(alertOf(await state(s.token)).level).toBe('red');
  });

  it('the state never carries the token or anything of the upstream but the 27 characters', async () => {
    await setAlerts(k.ids.org, { oblast: KHARKIV });
    up.state.oblasts = red(KHARKIV);
    await k.app.alerts.runCycle();
    const s = await k.pairScreen('A');
    const body = (await state(s.token)).body;
    expect(body).not.toContain(up.state.token);
    expect(Object.keys(JSON.parse(body).alert).sort()).toEqual(
      ['clearedAt', 'data', 'level', 'map', 'oblast', 'showMap', 'siren', 'since', 'source'].sort(),
    );
  });

  it('upstream failure: the schedule still loads, the alert block says no data', async () => {
    await setAlerts(k.ids.org, { oblast: KHARKIV });
    await k.app.alerts.runCycle(); // a quiet map first (the cached snapshot of earlier tests is gone)
    const f = await k.floor(1);
    await k.db.doctor.create({
      data: {
        organizationId: k.ids.org,
        floorId: f,
        spec: 'Терапевт',
        name: 'Один',
        cabinet: '1',
        hours: ['', '', '', '', ''],
      },
    });
    k.app.changes.versions.bump(k.ids.org);
    const s = await k.pairScreen('A', f);
    up.state.mode = 'unauthorized';
    await k.app.alerts.runCycle();
    const r = await state(s.token);
    expect(r.statusCode).toBe(200);
    expect((r.json() as PlayerState).doctors).toHaveLength(1);
    expect(alertOf(r)).toMatchObject({ level: 'none', data: false, map: null });
  });

  it('a failing alert read never fails the state', async () => {
    const s = await k.pairScreen('A');
    k.app.stateCache.clear();
    const spy = vi.spyOn(k.app.alerts, 'playerAlert').mockRejectedValueOnce(new Error('boom'));
    const r = await state(s.token);
    spy.mockRestore();
    expect(r.statusCode).toBe(200);
  });
});

describe('no token', () => {
  it('the service reports no_token and the state still works', async () => {
    const kk = await makeKit({
      prefix: 'alerts-notoken',
      app: { alerts: { client: null, autoStart: false } },
    });
    try {
      await kk.app.alerts.start({ loop: false });
      expect(kk.app.alerts.health()).toMatchObject({ status: 'no_token', hasData: false });
      const s = await kk.pairScreen('A');
      const r = await kk.player('GET', '/api/player/state', { token: s.token });
      expect(r.statusCode).toBe(200);
      expect((r.json() as PlayerState).alert).toMatchObject({ level: 'none', data: false });
    } finally {
      await kk.close();
    }
  });
});
