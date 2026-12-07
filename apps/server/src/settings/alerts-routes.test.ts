// Task 6.2: /api/settings/alerts (+ /status). Roles, validation, audit, reload, no secrets.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { alertStatusViewSchema } from '@medtablo/shared';
import { alertEntry, startFakeUpstream } from '../alerts/fake-upstream.js';
import { listForOblast } from '../alerts/regions/regions.js';
import { createAlertsClient } from '../alerts/upstream.js';
import { makeKit, type Kit } from '../screens/test-kit.js';

const TOKEN = 'SECRET-KEY-0123456789abcdef0123456789abcdef';
let k: Kit;
const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const wipe = async () => {
  await k.db.settings.deleteMany({ where: orgs() });
};
beforeAll(async () => {
  k = await makeKit({ prefix: 'alset' });
}, 600_000);
beforeEach(async () => {
  await wipe();
  await k.reset();
});
afterAll(async () => {
  await wipe();
  await k.close();
});

const URL = '/api/settings/alerts';
const body = (over: Record<string, unknown> = {}) => ({
  oblast: 21,
  regionId: '',
  partialAsYellow: false,
  siren: false,
  ...over,
});
const stored = (org = k.ids.org) => k.db.settings.findUnique({ where: { organizationId: org } });
const audit = () =>
  k.db.auditLog.findMany({ where: { organizationId: k.ids.org, entity: 'alerts-settings' } });

describe('GET /api/settings/alerts', () => {
  it('needs a session; every role reads the defaults uncached', async () => {
    expect((await k.call('GET', URL)).statusCode).toBe(401);
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', URL, who);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.json()).toEqual({
        oblast: null,
        regionId: null,
        partialAsYellow: true,
        siren: true,
        sirenSeconds: 30,
        showMap: true,
      });
    }
  });
});

describe('PUT /api/settings/alerts', () => {
  it('only an admin writes', async () => {
    expect((await k.call('PUT', URL, undefined, body())).statusCode).toBe(401);
    for (const who of ['editor', 'viewer']) {
      expect((await k.call('PUT', URL, who, body())).statusCode, who).toBe(403);
    }
    expect(await stored()).toBeNull();
  });

  it('editor and viewer get 403 BEFORE the body is validated', async () => {
    for (const who of ['editor', 'viewer']) {
      for (const bad of [{}, { oblast: 'x', junk: 1 }, body({ regionId: '999999' })]) {
        expect((await k.call('PUT', URL, who, bad)).statusCode, who).toBe(403);
      }
    }
    expect(await stored()).toBeNull();
  });

  // Kharkiv oblast is slot 21 (id 22): Chuhuivskyi raion 122, Kharkivskyi raion 124; Nikopol community
  // 351 belongs to Dnipropetrovsk (slot 3).
  it('saves, answers with the stored values, keeps the other sections, journals the change', async () => {
    const r = await k.call('PUT', URL, 'admin', body({ regionId: '124' }));
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toEqual({
      oblast: 21,
      regionId: '124',
      partialAsYellow: false,
      siren: false,
      sirenSeconds: 30,
      showMap: true,
    });
    const row = await stored();
    expect(row?.alerts).toMatchObject(r.json());
    expect(row?.langRotation).toEqual({ langs: ['uk', 'en'], seconds: 15 });
    expect((await k.call('GET', URL, 'viewer')).json()).toEqual(r.json());
    const rows = await audit();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0]?.details)).toContain('124');
  });

  it('"" and null clear the region; unchanged values write and journal nothing', async () => {
    await k.call('PUT', URL, 'admin', body({ regionId: '124' }));
    const r = await k.call('PUT', URL, 'admin', body({ regionId: null }));
    expect(r.json().regionId).toBeNull();
    const n = (await audit()).length;
    expect(n).toBe(2);
    const again = await k.call('PUT', URL, 'admin', body({ regionId: '' }));
    expect(again.statusCode).toBe(200);
    expect((await audit()).length).toBe(n);
  });

  it('regionId may be omitted (= none)', async () => {
    await k.call('PUT', URL, 'admin', body({ regionId: '124' }));
    const noRegion: Record<string, unknown> = { ...body() };
    delete noRegion.regionId;
    const r = await k.call('PUT', URL, 'admin', noRegion);
    expect(r.statusCode).toBe(200);
    expect(r.json().regionId).toBeNull();
  });

  it.each([
    ['oblast out of range', { oblast: 27 }],
    ['oblast negative', { oblast: -1 }],
    ['oblast fraction', { oblast: 1.5 }],
    ['oblast string', { oblast: '21' }],
    ['region with letters', { regionId: '12a' }],
    ['region with a path', { regionId: '1/../2' }],
    ['region too long', { regionId: '1234567' }],
    ['region a number', { regionId: 124 }],
    ['partialAsYellow not boolean', { partialAsYellow: 'yes' }],
    ['showMap not boolean', { showMap: 'yes' }],
    ['sirenSeconds below 10', { sirenSeconds: 9 }],
    ['sirenSeconds above 60', { sirenSeconds: 61 }],
    ['sirenSeconds a fraction', { sirenSeconds: 20.5 }],
    ['sirenSeconds a string', { sirenSeconds: '30' }],
    ['unknown field', { token: 'x' }],
    ['the old provider field', { hromadaUid: '564' }],
  ])('rejects %s with 400 and writes nothing', async (_n, over) => {
    const r = await k.call('PUT', URL, 'admin', body(over));
    expect(r.statusCode).toBe(400);
    expect(await stored()).toBeNull();
  });

  it.each([
    ['an id of another oblast (Nikopol under Kharkiv)', { regionId: '351' }],
    ['an unknown id', { regionId: '777777' }],
    ['the oblast itself', { regionId: '22' }],
    ['a region without any oblast', { oblast: null, regionId: '124' }],
    ['a region while the oblast changed (stale form)', { oblast: 3, regionId: '124' }],
    ['Sevastopol has no regions', { oblast: 18, regionId: '124' }],
  ])('422 with a Ukrainian message for %s, nothing written', async (_n, over) => {
    const r = await k.call('PUT', URL, 'admin', body(over));
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toMatchObject({ code: 'region_invalid' });
    expect(r.json().error.message).toMatch(/область/);
    expect(await stored()).toBeNull();
  });

  it('changing the oblast together with clearing the region is fine, and a district of the new oblast is too', async () => {
    await k.call('PUT', URL, 'admin', body({ regionId: '124' }));
    expect(
      (await k.call('PUT', URL, 'admin', body({ oblast: 3, regionId: null }))).statusCode,
    ).toBe(200);
    const r = await k.call('PUT', URL, 'admin', body({ oblast: 3, regionId: '351' }));
    expect(r.statusCode).toBe(200);
    expect(r.json().regionId).toBe('351');
  });

  it('reloads the alerts service: the organization block follows the new region', async () => {
    await k.call('PUT', URL, 'admin', body({ oblast: 13, siren: false }));
    const s = await k.app.alerts.statusFor(k.ids.org);
    expect(s.alert.oblast).toBe(13);
    expect(s.alert.siren).toBe(false);
    // another organization is untouched
    expect((await k.app.alerts.statusFor(k.ids.other)).alert.oblast).toBeNull();
  });

  it('a failing reload after the commit does not fail the save (the next cycle repairs it)', async () => {
    const spy = vi.spyOn(k.app.alerts, 'reload').mockRejectedValueOnce(new Error('db down'));
    try {
      const r = await k.call('PUT', URL, 'admin', body({ oblast: 5 }));
      expect(r.statusCode).toBe(200);
      expect((await stored())?.alerts).toMatchObject({ oblast: 5 });
    } finally {
      spy.mockRestore();
    }
  });

  it('sirenSeconds 10..60 is saved, journaled, defaults to 30 when omitted; the edges are accepted', async () => {
    for (const v of [10, 60, 45]) {
      const r = await k.call('PUT', URL, 'admin', body({ sirenSeconds: v }));
      expect(r.statusCode).toBe(200);
      expect(r.json().sirenSeconds).toBe(v);
      expect((await k.call('GET', URL, 'viewer')).json().sirenSeconds).toBe(v);
    }
    expect(JSON.stringify((await audit()).at(-1)?.details)).toContain('sirenSeconds');
    expect((await k.call('PUT', URL, 'admin', body())).json().sirenSeconds).toBe(30);
    // changing only the duration is a real change: written and journaled
    const n = (await audit()).length;
    await k.call('PUT', URL, 'admin', body({ sirenSeconds: 20 }));
    expect((await audit()).length).toBe(n + 1);
  });

  it('showMap is saved, journaled, defaults to true when omitted (an old client)', async () => {
    const r = await k.call('PUT', URL, 'admin', body({ showMap: false }));
    expect(r.json().showMap).toBe(false);
    expect((await k.call('GET', URL, 'viewer')).json().showMap).toBe(false);
    expect(JSON.stringify((await audit())[0]?.details)).toContain('showMap');
    expect((await k.call('PUT', URL, 'admin', body())).json().showMap).toBe(true);
  });

  it('the status carries this organization map and oblast (no secrets), null without a region', async () => {
    await k.app.alerts.reload(k.ids.org); // the service keeps state between tests; the table was wiped
    const none = (await k.call('GET', `${URL}/status`, 'admin')).json();
    expect(none).toMatchObject({ map: null, oblast: null });
    await k.call('PUT', URL, 'admin', body({ oblast: 13 }));
    const s = (await k.call('GET', `${URL}/status`, 'viewer')).json();
    expect(s.oblast).toBe(13);
    expect(s.map === null || /^[RYPNU]{27}$/.test(s.map)).toBe(true);
  });

  it('is tenant-scoped: another organization keeps its own settings', async () => {
    await k.call('PUT', URL, 'admin', body());
    expect(await stored(k.ids.other)).toBeNull();
  });
});

describe('GET /api/settings/alerts/status', () => {
  it('needs a session; any role reads; never cached', async () => {
    expect((await k.call('GET', `${URL}/status`)).statusCode).toBe(401);
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', `${URL}/status`, who);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
    }
  });

  it('has the documented shape, without a token reports no_token and carries no secret', async () => {
    const r = await k.call('GET', `${URL}/status`, 'admin');
    expect(r.json()).toMatchObject({
      status: 'no_token',
      hasData: false,
      consecutiveErrors: 0,
      lastError: null,
      level: 'none',
      source: 'api',
    });
    expect(Object.keys(r.json()).sort()).toEqual(
      [
        'consecutiveErrors',
        'effectiveIntervalSec',
        'hasData',
        'ignoredTypes',
        'lastError',
        'lastSuccessAt',
        'level',
        'map',
        'nextAttemptAt',
        'oblast',
        'snapshotAgeSec',
        'source',
        'status',
        'serverTime',
        'testActiveUntil',
        'testLevel',
        'unknownRegions',
      ].sort(),
    );
    expect(r.body).not.toContain(TOKEN);
    expect(r.body).not.toContain('uidChanges');
    expect(r.body).not.toContain('hromada');
    expect(alertStatusViewSchema.safeParse(r.json()).success).toBe(true);
  });
});

describe('GET /api/alerts/regions', () => {
  const R = '/api/alerts/regions';

  it('needs a session; every role reads; never cached', async () => {
    expect((await k.call('GET', `${R}?oblast=21`)).statusCode).toBe(401);
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', `${R}?oblast=21`, who);
      expect(r.statusCode, who).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
    }
  });

  it('lists the districts first, then the communities with their district, of that oblast only', async () => {
    const r = await k.call('GET', `${R}?oblast=3`, 'viewer');
    const list = r.json() as { id: string; name: string; type: string; districtId?: string }[];
    expect(list).toEqual(listForOblast(3));
    expect(list.find((x) => x.id === '47')).toMatchObject({ type: 'District' });
    expect(list.find((x) => x.id === '351')).toMatchObject({ type: 'Community', districtId: '47' });
    expect(list.find((x) => x.id === '124')).toBeUndefined(); // a Kharkiv district
    expect(r.body.length).toBeLessThan(40_000);
    // the provider is not called: the list is static
    expect(Object.keys(list[0]!).sort()).toEqual(['id', 'name', 'type']);
  });

  it('an oblast without regions answers an empty list (Kyiv city, Sevastopol)', async () => {
    for (const o of [9, 18, 0]) {
      expect((await k.call('GET', `${R}?oblast=${o}`, 'admin')).json()).toEqual([]);
    }
  });

  it.each(['', '?oblast=27', '?oblast=-1', '?oblast=x', '?oblast=1.5', '?oblast=1&x=2'])(
    'rejects %j with 400',
    async (q) => {
      expect((await k.call('GET', `${R}${q}`, 'admin')).statusCode).toBe(400);
    },
  );
});

describe('the provider key', () => {
  it('is in no API response and no audit row, also while the service uses it', async () => {
    const up = await startFakeUpstream({ token: TOKEN, alerts: [alertEntry('22', 'Red')] });
    const own = await makeKit({
      prefix: 'alkey',
      logLevel: 'debug',
      app: { alerts: { client: createAlertsClient({ baseUrl: up.url, token: TOKEN }) } },
    });
    try {
      const bodies: string[] = [];
      const see = async (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) => {
        const r = await own.call(method, url, 'admin', payload);
        bodies.push(r.body, JSON.stringify(r.headers));
        return r;
      };
      await see('PUT', URL, body());
      await own.app.alerts.runCycle();
      up.state.mode = 'unauthorized';
      await own.app.alerts.runCycle();
      for (const url of [URL, `${URL}/status`, '/api/alerts/regions?oblast=21', '/api/health'])
        await see('GET', url);
      await see('PUT', URL, { junk: TOKEN.slice(0, 4) });
      await see('POST', `${URL}/test`, { level: 'red' });
      const screen = await own.pairScreen('A');
      bodies.push((await own.player('GET', '/api/player/state', { token: screen.token })).body);
      await own.app.alerts.idle();
      const rows = await own.db.auditLog.findMany({ where: { organizationId: own.ids.org } });
      expect(up.requests.length).toBeGreaterThan(0); // the key really was in use
      expect(rows.length).toBeGreaterThan(0);
      expect(bodies.join('') + JSON.stringify(rows) + own.logs.join('')).not.toContain(TOKEN);
    } finally {
      await own.db.settings.deleteMany({ where: { organizationId: own.ids.org } });
      await own.close();
      await up.close();
    }
  }, 600_000);
});
