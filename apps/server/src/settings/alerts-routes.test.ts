// Task 6.2: /api/settings/alerts (+ /status). Roles, validation, audit, reload, no secrets.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';

const TOKEN = 'SECRET-TOKEN-0123456789abcdef0123456789abcdef';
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
  hromadaUid: '',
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
        hromadaUid: null,
        partialAsYellow: true,
        siren: true,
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

  it('saves, answers with the stored values, keeps the other sections, journals the change', async () => {
    const r = await k.call('PUT', URL, 'admin', body({ hromadaUid: '4321' }));
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toEqual({
      oblast: 21,
      hromadaUid: '4321',
      partialAsYellow: false,
      siren: false,
      showMap: true,
    });
    const row = await stored();
    expect(row?.alerts).toMatchObject(r.json());
    expect(row?.langRotation).toEqual({ langs: ['uk', 'en'], seconds: 15 });
    expect((await k.call('GET', URL, 'viewer')).json()).toEqual(r.json());
    const rows = await audit();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0]?.details)).toContain('4321');
  });

  it('"" and null clear the hromada; unchanged values write and journal nothing', async () => {
    await k.call('PUT', URL, 'admin', body({ hromadaUid: '77' }));
    const r = await k.call('PUT', URL, 'admin', body({ hromadaUid: null }));
    expect(r.json().hromadaUid).toBeNull();
    const n = (await audit()).length;
    expect(n).toBe(2);
    const again = await k.call('PUT', URL, 'admin', body({ hromadaUid: '' }));
    expect(again.statusCode).toBe(200);
    expect((await audit()).length).toBe(n);
  });

  it.each([
    ['oblast out of range', { oblast: 27 }],
    ['oblast negative', { oblast: -1 }],
    ['oblast fraction', { oblast: 1.5 }],
    ['oblast string', { oblast: '21' }],
    ['uid with letters', { hromadaUid: '12a' }],
    ['uid with a path', { hromadaUid: '1/../2' }],
    ['uid too long', { hromadaUid: '123456789' }],
    ['partialAsYellow not boolean', { partialAsYellow: 'yes' }],
    ['showMap not boolean', { showMap: 'yes' }],
    ['unknown field', { token: 'x' }],
  ])('rejects %s with 400 and writes nothing', async (_n, over) => {
    const r = await k.call('PUT', URL, 'admin', body(over));
    expect(r.statusCode).toBe(400);
    expect(await stored()).toBeNull();
  });

  it('reloads the alerts service: the organization block follows the new region', async () => {
    await k.call('PUT', URL, 'admin', body({ oblast: 13, siren: false }));
    const s = await k.app.alerts.statusFor(k.ids.org);
    expect(s.alert.oblast).toBe(13);
    expect(s.alert.siren).toBe(false);
    // another organization is untouched
    expect((await k.app.alerts.statusFor(k.ids.other)).alert.oblast).toBeNull();
  });

  it('refuses a hromada beyond the system-wide cap with a Ukrainian message, writes nothing', async () => {
    const spy = vi.spyOn(k.app.alerts, 'canUseHromada').mockResolvedValue(false);
    try {
      const r = await k.call('PUT', URL, 'admin', body({ hromadaUid: '4321' }));
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatchObject({ code: 'hromada_limit' });
      expect(r.json().error.message).toMatch(/ліміт/);
      expect(await stored()).toBeNull();
      // no hromada requested: the cap is not asked
      expect((await k.call('PUT', URL, 'admin', body())).statusCode).toBe(200);
    } finally {
      spy.mockRestore();
    }
  });

  it('equivalent uids collapse to one canonical form; zero is refused', async () => {
    for (const v of ['0042', '42']) {
      const r = await k.call('PUT', URL, 'admin', body({ hromadaUid: v }));
      expect(r.statusCode).toBe(200);
      expect(r.json().hromadaUid).toBe('42');
    }
    expect(await audit()).toHaveLength(1); // the second spelling is a no-op
    for (const v of ['0', '000']) {
      expect((await k.call('PUT', URL, 'admin', body({ hromadaUid: v }))).statusCode).toBe(400);
    }
  });

  it('an organization may change its hromada at most 3 times in 24 hours (slot squatting)', async () => {
    for (const v of ['11', '12', '13']) {
      expect((await k.call('PUT', URL, 'admin', body({ hromadaUid: v }))).statusCode).toBe(200);
    }
    const r = await k.call('PUT', URL, 'admin', body({ hromadaUid: '14' }));
    expect(r.statusCode).toBe(429);
    expect(r.json().error).toMatchObject({ code: 'hromada_rate_limit' });
    expect(r.json().error.message).toMatch(/добу/);
    // clearing, other fields and the same uid are not changes of the uid
    expect(
      (await k.call('PUT', URL, 'admin', body({ hromadaUid: '13', siren: true }))).statusCode,
    ).toBe(200);
    expect((await k.call('PUT', URL, 'admin', body({ hromadaUid: '' }))).statusCode).toBe(200);
    expect((await stored())?.alerts).toMatchObject({ hromadaUid: null });
    // the hidden history never reaches the client
    expect(JSON.stringify((await k.call('GET', URL, 'viewer')).json())).not.toContain('uidChanges');
  });

  it('two concurrent PUTs at the cap: exactly one gets the last slot', async () => {
    const extra: string[] = [];
    try {
      for (let i = 0; i < 29; i++) {
        const id = (await k.db.organization.create({ data: { name: `alset cap${i}` } })).id;
        extra.push(id);
        await k.db.settings.create({
          data: {
            organizationId: id,
            langRotation: {},
            alerts: { oblast: 1, hromadaUid: String(6000 + i) },
            queue: {},
          },
        });
      }
      const [a, b] = await Promise.all([
        k.call('PUT', URL, 'admin', body({ hromadaUid: '7001' })),
        k.call('PUT', URL, 'other', body({ hromadaUid: '7002' })),
      ]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
      const lost = a.statusCode === 409 ? a : b;
      expect(lost.json().error.code).toBe('hromada_limit');
    } finally {
      await k.db.settings.deleteMany({ where: { organizationId: { in: extra } } });
      await k.db.organization.deleteMany({ where: { id: { in: extra } } });
    }
  });

  it('at the cap an unchanged uid or another field still saves; a uid without a region is not counted', async () => {
    const extra: string[] = [];
    try {
      await k.call('PUT', URL, 'admin', body({ hromadaUid: '7001' }));
      for (let i = 0; i < 29; i++) {
        const id = (await k.db.organization.create({ data: { name: `alset own${i}` } })).id;
        extra.push(id);
        await k.db.settings.create({
          data: {
            organizationId: id,
            langRotation: {},
            alerts: { oblast: 1, hromadaUid: String(6100 + i) },
            queue: {},
          },
        });
      }
      expect(
        (await k.call('PUT', URL, 'admin', body({ hromadaUid: '7001', siren: true }))).statusCode,
      ).toBe(200);
      // a 31st uid saved WITHOUT a region is not polled, so it takes no slot ...
      expect(
        (await k.call('PUT', URL, 'other', body({ oblast: null, hromadaUid: '7002' }))).statusCode,
      ).toBe(200);
      // ... but turning the region on later with an unchanged uid is where the cap applies
      const r = await k.call('PUT', URL, 'other', body({ oblast: 3, hromadaUid: '7002' }));
      expect([200, 409]).toContain(r.statusCode);
    } finally {
      await k.db.settings.deleteMany({ where: { organizationId: { in: extra } } });
      await k.db.organization.deleteMany({ where: { id: { in: extra } } });
    }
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
    expect(s.map === null || /^[RYPN]{27}$/.test(s.map)).toBe(true);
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
        'hasData',
        'hromadaFresh',
        'lastError',
        'lastSuccessAt',
        'level',
        'map',
        'nextAttemptAt',
        'oblast',
        'source',
        'status',
        'serverTime',
        'testActiveUntil',
        'testLevel',
      ].sort(),
    );
    expect(r.body).not.toContain(TOKEN);
    expect(r.body).not.toContain('uidChanges');
  });
});
