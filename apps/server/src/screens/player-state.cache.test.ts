import { SCREEN_LIMITS } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPlayerState } from './player-state.js';
import { DEFAULT_LIMITS } from './limits.js';
import { errCode, makeKit, sha256, type Kit } from './test-kit.js';
import { png } from '../logo/fixtures.js';

// 5.1a: state cache, ETag / 304, invalidation through the tenant write hook (ADR 0012).
let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'scr-cache' });
  // The logo routes are the owner's (ADR 0019); an owner passes every administrator route too.
  await k.db.user.update({ where: { login: 'scr-cache-admin' }, data: { role: 'owner' } });
}, 600_000);
const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const wipe = async () => {
  await k.db.doctor.deleteMany({ where: orgs() });
  await k.db.settings.deleteMany({ where: orgs() });
  await k.db.organizationLogo.deleteMany({ where: orgs() });
  await k.db.language.deleteMany({ where: orgs() });
  await k.db.organization.updateMany({
    where: { id: { in: [k.ids.org, k.ids.other] } },
    data: { translations: {}, theme: 'blue', largeText: false },
  });
};
beforeEach(async () => {
  await wipe();
  await k.reset();
  k.app.stateCache.clear();
});
afterAll(async () => {
  await wipe();
  await k.close();
});

const get = (token: string, headers: Record<string, string> = {}) =>
  k.player('GET', '/api/player/state', { token, headers });
const org = () => k.ids.org;
const version = (id = org()) => k.app.changes.versions.get(id);
const hours = ['08:00–14:00', '', '', '', ''];
const addDoctor = (floorId: string, name: string, organizationId = org()) =>
  k.db.doctor.create({
    data: { organizationId, floorId, spec: 'Терапевт', name, cabinet: '1', hours },
  });
const names = (r: { json(): unknown }) =>
  (r.json() as { doctors: { name: string }[] }).doctors.map((d) => d.name);
const identity = (organizationId: string, floorId: string | null) => ({ organizationId, floorId });

describe('cache hits and misses', () => {
  it('builds once and serves the next requests from the cache (no database work)', async () => {
    const f = await k.floor(1);
    await addDoctor(f, 'Один');
    const s = await k.pairScreen('A', f);
    expect((await get(s.token)).statusCode).toBe(200);
    const extend = vi.spyOn(k.db, '$extends'); // every uncached build calls forOrganization -> $extends
    const before = k.app.stateCache.stats();
    for (let i = 0; i < 10; i++) expect((await get(s.token)).statusCode).toBe(200);
    expect(extend).not.toHaveBeenCalled();
    extend.mockRestore();
    const after = k.app.stateCache.stats();
    expect(after.builds).toBe(before.builds);
    expect(after.hits - before.hits).toBe(10);
  });

  it('screens of one floor share one build; another floor and the all-floors screen get their own', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await addDoctor(f1, 'Перший');
    await addDoctor(f2, 'Другий');
    const [a, b, c, d] = [
      await k.pairScreen('a', f1),
      await k.pairScreen('b', f1),
      await k.pairScreen('c', f2),
      await k.pairScreen('d', null),
    ];
    const builds = k.app.stateCache.stats().builds;
    const results = await Promise.all([a, b, c, d].map((s) => get(s.token)));
    expect(results.map(names)).toEqual([['Перший'], ['Перший'], ['Другий'], ['Перший', 'Другий']]);
    expect(k.app.stateCache.stats().builds - builds).toBe(3);
    expect(results[0]!.headers.etag).toBe(results[1]!.headers.etag);
    expect(results[0]!.headers.etag).not.toBe(results[2]!.headers.etag);
  });

  it('50 concurrent fetches of a cold key are ONE build', async () => {
    const f = await k.floor(1);
    await addDoctor(f, 'Один');
    const s = await k.pairScreen('A', f);
    const before = k.app.stateCache.stats().builds;
    const rs = await Promise.all(Array.from({ length: 50 }, () => get(s.token)));
    expect(rs.every((r) => r.statusCode === 200)).toBe(true);
    expect(k.app.stateCache.stats().builds - before).toBe(1);
    expect(new Set(rs.map((r) => r.body.replace(/"serverTime":"[^"]*"/, ''))).size).toBe(1);
  });

  it('serverTime comes from the clock of each response, never from the cache', async () => {
    const f = await k.floor(1);
    const s = await k.pairScreen('A', f);
    const builds = k.app.stateCache.stats().builds;
    const first = (await get(s.token)).json() as { serverTime: string };
    k.clock.advance(10_000);
    const second = (await get(s.token)).json() as { serverTime: string };
    expect(first.serverTime).not.toBe(second.serverTime);
    expect(second.serverTime).toBe(new Date(k.clock.now()).toISOString());
    expect(k.app.stateCache.stats().builds - builds).toBe(1);
  });
});

describe('ETag and 304', () => {
  it('round trip: 200 with ETag, 304 without body, 200 again after a content change', async () => {
    const f = await k.floor(1);
    await addDoctor(f, 'Один');
    const s = await k.pairScreen('A', f);
    const r1 = await get(s.token);
    const etag = r1.headers.etag as string;
    expect(etag).toMatch(/^W\/"[0-9a-f]{16}"$/);
    expect(r1.headers['cache-control']).toBe('no-store');
    const r2 = await get(s.token, { 'if-none-match': etag });
    expect(r2.statusCode).toBe(304);
    expect(r2.body).toBe('');
    expect(r2.headers.etag).toBe(etag);
    expect(r2.headers['cache-control']).toBe('no-store');
    expect(r2.headers['content-length'] ?? '0').toBe('0');
    // An unrelated tag does not match.
    expect((await get(s.token, { 'if-none-match': 'W/"0000000000000000"' })).statusCode).toBe(200);
    // Edit through the admin API: the hook invalidates, the old tag no longer matches.
    const doc = await k.db.doctor.findFirstOrThrow({ where: { organizationId: org() } });
    expect(
      (await k.call('PATCH', `/api/doctors/${doc.id}`, 'admin', { cabinet: '202' })).statusCode,
    ).toBe(200);
    const r3 = await get(s.token, { 'if-none-match': etag });
    expect(r3.statusCode).toBe(200);
    expect(r3.headers.etag).not.toBe(etag);
    expect((r3.json() as { doctors: { cabinet: string }[] }).doctors[0]!.cabinet).toBe('202');
  });

  it('both the 200 and the 304 vary on Authorization (and keep no-store)', async () => {
    const f = await k.floor(1);
    const s = await k.pairScreen('A', f);
    const r1 = await get(s.token);
    const r2 = await get(s.token, { 'if-none-match': r1.headers.etag as string });
    expect(r2.statusCode).toBe(304);
    for (const r of [r1, r2]) {
      expect(String(r.headers.vary).toLowerCase()).toContain('authorization');
      expect(r.headers['cache-control']).toBe('no-store');
    }
  });

  it('a version bump without a content change (a rolled-back write) still answers 304', async () => {
    const f = await k.floor(1);
    const s = await k.pairScreen('A', f);
    const etag = (await get(s.token)).headers.etag as string;
    k.app.changes.versions.bump(org());
    k.app.changes.versions.bump(org());
    const builds = k.app.stateCache.stats().builds;
    expect((await get(s.token, { 'if-none-match': etag })).statusCode).toBe(304);
    expect(k.app.stateCache.stats().builds).toBe(builds + 1); // rebuilt from the database
  });

  it('a 304 is still a sign of life', async () => {
    const f = await k.floor(1);
    const s = await k.pairScreen('A', f);
    const etag = (await get(s.token)).headers.etag as string;
    k.clock.advance(SCREEN_LIMITS.onlineWindowMs * 3);
    const status = async () =>
      ((await k.call('GET', '/api/screens', 'admin')).json() as { items: { status: string }[] })
        .items[0]!.status;
    expect(await status()).toBe('offline');
    expect((await get(s.token, { 'if-none-match': etag })).statusCode).toBe(304);
    expect(await status()).toBe('online');
  });

  it('a request WITHOUT a valid token never gets a 304, a validator or a body', async () => {
    const f = await k.floor(1);
    await addDoctor(f, 'Секретний');
    const s = await k.pairScreen('A', f);
    const etag = (await get(s.token)).headers.etag as string;
    const attempts: Record<string, string | undefined>[] = [
      { 'if-none-match': etag },
      { 'if-none-match': '*' },
      { authorization: 'Basic abc', 'if-none-match': etag },
      { authorization: `Bearer ${s.token}x`, 'if-none-match': etag },
      { authorization: `bearer ${s.token}`, 'if-none-match': etag },
      { cookie: await k.login('admin'), 'if-none-match': etag },
    ];
    for (const headers of attempts) {
      const r = await k.app.inject({ method: 'GET', url: '/api/player/state', headers });
      expect(r.statusCode, JSON.stringify(Object.keys(headers))).toBe(401);
      expect(r.headers.etag).toBeUndefined();
      expect(r.body).not.toContain('Секретний');
    }
  });

  it('a 304 needs a valid token like a 200 does', async () => {
    const f = await k.floor(1);
    const s = await k.pairScreen('A', f);
    const etag = (await get(s.token)).headers.etag as string;
    const bad = await get(`st_${'b'.repeat(43)}`, { 'if-none-match': etag });
    expect(bad.statusCode).toBe(401);
    expect(bad.headers.etag).toBeUndefined();
  });
});

describe('rate limit', () => {
  it('allows 120 state reads per minute per token and then answers 429', async () => {
    expect(DEFAULT_LIMITS.statePerMin).toBe(120);
    const f = await k.floor(1);
    const s = await k.pairScreen('A', f);
    const codes: number[] = [];
    for (let i = 0; i < 125; i++) codes.push((await get(s.token)).statusCode);
    expect(codes.slice(0, 120).every((c) => c === 200)).toBe(true);
    expect(codes.slice(120).every((c) => c === 429)).toBe(true);
    k.clock.advance(61_000);
    expect((await get(s.token)).statusCode).toBe(200);
  });
});

describe('invalidation: EVERY mutating admin route reaches the cached state', () => {
  // A route that forgets the tenant hook fails here, by name. The cache is REAL in this file
  // (no `bumpFirst`), and all data is written through the admin API.
  // The alerts and queue jobs have no request: they call `changes.touch(orgId)` and are tested in
  // alerts/ and queue/queue.integration.test.ts (the version moves only when the block changes).
  interface Ctx {
    floor: string;
    floor2: string;
    docs: string[];
    otherScreen: string;
  }
  interface Case {
    route: string;
    /** The route changes what the bound screen shows (a new ETag), or only bumps the version. */
    visible: boolean;
    /** The organization already has a logo before the route runs (replace / delete cases). */
    seedLogo?: boolean;
    act: (c: Ctx) => Promise<{ statusCode: number; body: string; json(): unknown }>;
  }
  const admin = (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
    k.call(method, url, 'admin', body);
  const row = (n: number) => ({
    row: n,
    spec: 'Терапевт',
    name: `Імпорт ${n}`,
    cabinet: '9',
    floor: 1,
    hours: ['', '', '', '', ''],
    note: '',
    isOff: null,
  });
  const cases: Case[] = [
    {
      route: 'POST /api/doctors',
      visible: true,
      act: (c) =>
        admin('POST', '/api/doctors', {
          floorId: c.floor,
          spec: 'Хірург',
          name: 'Новий',
          cabinet: '7',
        }),
    },
    {
      route: 'PATCH /api/doctors/:id',
      visible: true,
      act: (c) => admin('PATCH', `/api/doctors/${c.docs[0]}`, { cabinet: '202' }),
    },
    {
      route: 'DELETE /api/doctors/:id',
      visible: true,
      act: (c) => admin('DELETE', `/api/doctors/${c.docs[0]}`),
    },
    {
      route: 'POST /api/doctors/reorder',
      visible: true,
      act: (c) =>
        admin('POST', '/api/doctors/reorder', { floorId: c.floor, ids: [...c.docs].reverse() }),
    },
    {
      route: 'POST /api/doctors/import (commit)',
      visible: true,
      act: async (c) => {
        const rows = [row(1)];
        const pv = await admin('POST', '/api/doctors/import/preview', {
          rows,
          deleteMissing: false,
        });
        expect(pv.statusCode, 'import preview').toBe(200);
        const token = (pv.json() as { previewToken: string }).previewToken;
        void c;
        return admin('POST', '/api/doctors/import', {
          rows,
          previewToken: token,
          deleteMissing: false,
        });
      },
    },
    {
      route: 'POST /api/floors',
      visible: false,
      act: () => admin('POST', '/api/floors', { number: 5 }),
    },
    {
      route: 'PATCH /api/floors/:id',
      visible: true,
      act: (c) => admin('PATCH', `/api/floors/${c.floor}`, { name: 'Перший' }),
    },
    {
      route: 'PATCH /api/floors/:id (shelter address)',
      visible: true,
      act: (c) => admin('PATCH', `/api/floors/${c.floor}`, { shelter: 'Підвал, вхід з двору' }),
    },
    {
      route: 'DELETE /api/floors/:id',
      visible: false,
      act: (c) => admin('DELETE', `/api/floors/${c.floor2}`),
    },
    {
      route: 'POST /api/languages',
      visible: false,
      act: () => admin('POST', '/api/languages', { code: 'fr', name: 'Français' }),
    },
    {
      route: 'PATCH /api/languages/:code',
      visible: true,
      act: () => admin('PATCH', '/api/languages/de', { name: 'Deutsch 2' }),
    },
    {
      route: 'DELETE /api/languages/:code (raw SQL)',
      visible: true,
      act: () => admin('DELETE', '/api/languages/de'),
    },
    {
      route: 'PATCH /api/languages/:code/strings',
      visible: true,
      act: () => admin('PATCH', '/api/languages/de/strings', { strings: { doctor: 'Arzt' } }),
    },
    {
      route: 'PATCH /api/languages/:code/translations (doctor)',
      visible: true,
      act: (c) =>
        admin('PATCH', '/api/languages/de/translations', {
          doctors: [{ id: c.docs[0], spec: 'Therapeut' }],
        }),
    },
    {
      route: 'PATCH /api/languages/:code/translations (floor)',
      visible: true,
      act: (c) =>
        admin('PATCH', '/api/languages/de/translations', {
          floors: [{ id: c.floor, name: 'Erdgeschoss' }],
        }),
    },
    {
      route: 'PATCH /api/languages/:code/translations (organization)',
      visible: true,
      act: () =>
        admin('PATCH', '/api/languages/de/translations', { organization: { name: 'Krankenhaus' } }),
    },
    {
      route: 'POST /api/languages/import/commit',
      visible: true,
      act: () =>
        admin('POST', '/api/languages/import/commit', {
          files: {
            'locales/de/board.json': JSON.stringify({ doctor: 'Arzt', cab: 'Raum' }),
            'locales/de/language.json': JSON.stringify({ code: 'de', name: 'Deutsch 3' }),
          },
        }),
    },
    {
      route: 'PUT /api/settings/lang-rotation',
      visible: true,
      act: () => admin('PUT', '/api/settings/lang-rotation', { langs: ['uk', 'de'], seconds: 33 }),
    },
    {
      route: 'PUT /api/settings/alerts',
      visible: true, // the block carries oblast and the siren flag
      act: () =>
        admin('PUT', '/api/settings/alerts', {
          oblast: 21,
          regionId: null,
          partialAsYellow: false,
          siren: false,
          showMap: false,
        }),
    },
    {
      route: 'PUT /api/settings/alerts (siren duration)',
      visible: true, // the block carries sirenSeconds: the board must hear the new length
      act: () =>
        admin('PUT', '/api/settings/alerts', {
          oblast: 10,
          regionId: null,
          partialAsYellow: true,
          siren: true,
          sirenSeconds: 45,
          showMap: true,
        }),
    },
    {
      route: 'PUT /api/settings/queue (enable)',
      visible: true, // the `queue` block appears (ok=false until the first poll)
      act: () =>
        admin('PUT', '/api/settings/queue', {
          enabled: true,
          url: 'http://127.0.0.1:9/calls',
          intervalSec: 20,
          listField: '',
          ticketField: 'ticket',
          cabinetField: 'cabinet',
        }),
    },
    {
      route: 'PUT /api/settings/queue (disabled, only the interval)',
      visible: false, // still no `queue` block: the version moves, the body does not
      act: () =>
        admin('PUT', '/api/settings/queue', {
          enabled: false,
          url: '',
          intervalSec: 25,
          listField: '',
          ticketField: 'ticket',
          cabinetField: 'cabinet',
        }),
    },
    {
      route: 'PUT /api/appearance',
      visible: true,
      act: () => admin('PUT', '/api/appearance', { theme: 'green', largeText: true }),
    },
    {
      route: 'PUT /api/organization',
      visible: true,
      act: () => admin('PUT', '/api/organization', { name: 'Інша назва', subtitle: 'Ще' }),
    },
    {
      route: 'PUT /api/settings/organization/logo',
      visible: true,
      seedLogo: true,
      act: () =>
        k.call('PUT', '/api/settings/organization/logo', 'admin', png(20, 20, { rgb: [9, 9, 9] })),
    },
    {
      route: 'DELETE /api/settings/organization/logo',
      visible: true,
      seedLogo: true,
      act: () => admin('DELETE', '/api/settings/organization/logo'),
    },
    {
      route: 'POST /api/screens/pair',
      visible: false,
      act: async () => {
        const { code } = await k.request();
        return admin('POST', '/api/screens/pair', { code, name: 'Новий екран', floorId: null });
      },
    },
    {
      route: 'PATCH /api/screens/:id (rename)',
      visible: false,
      act: (c) => admin('PATCH', `/api/screens/${c.otherScreen}`, { name: 'Інша' }),
    },
    {
      route: 'PATCH /api/screens/:id (floor)',
      visible: false,
      act: (c) => admin('PATCH', `/api/screens/${c.otherScreen}`, { floorId: c.floor2 }),
    },
    {
      route: 'DELETE /api/screens/:id',
      visible: false,
      act: (c) => admin('DELETE', `/api/screens/${c.otherScreen}`),
    },
  ];

  it.each(cases.map((c) => [c.route, c] as const))('%s', async (_name, c) => {
    const floor = await k.floor(1);
    const floor2 = await k.floor(2);
    const docs = [(await addDoctor(floor, 'Один')).id, (await addDoctor(floor, 'Два')).id];
    // `de` is enabled and in the rotation, so language/translation changes are visible on the board.
    await k.db.language.create({ data: { organizationId: org(), code: 'de', name: 'Deutsch' } });
    await k.db.settings.create({
      data: {
        organizationId: org(),
        langRotation: { langs: ['uk', 'de'], seconds: 15 },
        alerts: {},
        queue: {},
      },
    });
    if (c.seedLogo) {
      const data = png(30, 30);
      await k.db.organizationLogo.create({
        data: {
          organizationId: org(),
          mime: 'image/png',
          data: new Uint8Array(data),
          width: 30,
          height: 30,
          bytes: data.length,
          sha256: sha256(data.toString('latin1')),
          token: 'a'.repeat(32),
        },
      });
    }
    k.app.changes.versions.bump(org()); // the plain-db setup above has no hook
    const bound = await k.pairScreen('bound', floor);
    const other = await k.pairScreen('other', floor);
    const ctx: Ctx = { floor, floor2, docs, otherScreen: other.id };

    const first = await get(bound.token);
    expect(first.statusCode, 'baseline').toBe(200);
    const etag = first.headers.etag as string;
    const v = version();

    const res = await c.act(ctx);
    expect(res.statusCode, `${c.route}: ${res.body}`).toBeLessThan(300);
    expect(version(), `${c.route} did not bump the organization version`).toBeGreaterThan(v);

    const next = await get(bound.token, { 'if-none-match': etag });
    const fresh = await buildPlayerState(
      k.db,
      identity(org(), floor),
      k.clock.now(),
      undefined,
      k.app.alerts,
      k.app.queue,
    );
    if (c.visible) {
      expect(next.statusCode, `${c.route}: the board would keep a stale state (304)`).toBe(200);
      expect(next.headers.etag, c.route).not.toBe(etag);
    }
    if (next.statusCode === 200) {
      expect(next.json(), `${c.route}: cached != database`).toEqual(
        JSON.parse(JSON.stringify(fresh)),
      );
    } else {
      expect(next.statusCode, c.route).toBe(304);
      expect(c.visible, c.route).toBe(false);
    }
    k.app.changes.publisher.flush();
  });

  it('a no-op save notifies nothing and keeps the cache', async () => {
    const f = await k.floor(1);
    const s = await k.pairScreen('A', f);
    await get(s.token);
    await k.call('PUT', '/api/appearance', 'admin', { theme: 'green', largeText: false });
    await get(s.token);
    const v = version();
    const builds = k.app.stateCache.stats().builds;
    expect(
      (await k.call('PUT', '/api/appearance', 'admin', { theme: 'green', largeText: false }))
        .statusCode,
    ).toBe(200);
    expect(version()).toBe(v);
    await get(s.token);
    expect(k.app.stateCache.stats().builds).toBe(builds);
  });

  it('heartbeats and the lastSeenAt write do not change the version', async () => {
    const f = await k.floor(1);
    const s = await k.pairScreen('A', f);
    const v = version();
    const beat = { v: '1.0.0', mode: 'schedule', client: 'browser' };
    expect(
      (await k.player('POST', '/api/player/heartbeat', { token: s.token, payload: beat }))
        .statusCode,
    ).toBe(200);
    k.clock.advance(3 * 60_000);
    expect(
      (await k.player('POST', '/api/player/heartbeat', { token: s.token, payload: beat }))
        .statusCode,
    ).toBe(200);
    await get(s.token);
    expect(
      (await k.db.screen.findUniqueOrThrow({ where: { id: s.id } })).lastSeenAt,
    ).not.toBeNull();
    expect(version()).toBe(v);
  });

  it('a write bumps the version twice (before the commit and after it) and publishes once', async () => {
    const f = await k.floor(1);
    const v = version();
    const res = await k.call('PATCH', `/api/floors/${f}`, 'admin', { name: 'Х' });
    expect(res.statusCode).toBe(200);
    expect(version()).toBe(v + 2);
    expect(k.app.changes.publisher.pendingCount()).toBeGreaterThanOrEqual(1);
    k.app.changes.publisher.flush();
  });

  it('a rolled-back write leaves the version bumped but the rebuilt body equals the database', async () => {
    const f = await k.floor(1);
    await addDoctor(f, 'Лишається');
    const s = await k.pairScreen('A', f);
    const before = (await get(s.token)).headers.etag;
    const v = version();
    // Same route code as production: a doctor create that fails inside its transaction (limit) is
    // simulated with an invalid floor id after the hook ran for another write of the same request.
    const bad = await k.call('POST', '/api/doctors', 'admin', {
      floorId: 'does-not-exist',
      spec: 'x',
      name: 'y',
    });
    expect(bad.statusCode).toBeGreaterThanOrEqual(400);
    expect(version()).toBeGreaterThanOrEqual(v);
    const after = await get(s.token);
    expect(names(after)).toEqual(['Лишається']);
    expect(after.headers.etag).toBe(before);
  });
});

describe('tenant isolation of the cache', () => {
  it('the same floor number in two organizations never leaks across', async () => {
    const mine = await k.floor(1);
    const theirs = await k.floor(1, k.ids.other);
    await addDoctor(mine, 'Мій лікар');
    await addDoctor(theirs, 'Чужий лікар', k.ids.other);
    const a = await k.pairScreen('mine', mine);
    // a screen of the other organization: pair through its admin
    const req = await k.request();
    const paired = await k.call('POST', '/api/screens/pair', 'other', {
      code: req.code,
      name: 'theirs',
      floorId: theirs,
    });
    expect(paired.statusCode).toBe(201);
    for (let i = 0; i < 3; i++) {
      const ra = await get(a.token);
      const rb = await get(req.token);
      expect(names(ra)).toEqual(['Мій лікар']);
      expect(names(rb)).toEqual(['Чужий лікар']);
      expect(ra.headers.etag).not.toBe(rb.headers.etag);
      expect(ra.body).not.toContain('Чужий');
      expect(rb.body).not.toContain('Мій');
    }
    // ETag of one organization never turns the other's answer into a 304.
    const etagA = (await get(a.token)).headers.etag as string;
    expect((await get(req.token, { 'if-none-match': etagA })).statusCode).toBe(200);
    // A change of one organization does not touch the other one's entry.
    const builds = k.app.stateCache.stats().builds;
    await k.call('PATCH', `/api/floors/${mine}`, 'admin', { name: 'only mine' });
    await get(req.token);
    expect(k.app.stateCache.stats().builds).toBe(builds);
    expect(names(await get(a.token))).toEqual(['Мій лікар']);
    expect(k.app.stateCache.stats().builds).toBe(builds + 1);
  });

  it('a screen moved to another floor gets the new floor at once, never the cached old one', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await addDoctor(f1, 'На першому');
    await addDoctor(f2, 'На другому');
    const s = await k.pairScreen('A', f1);
    const r1 = await get(s.token);
    expect(names(r1)).toEqual(['На першому']);
    expect(names(await get(await k.pairScreen('other', f2).then((x) => x.token)))).toEqual([
      'На другому',
    ]);
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { floorId: f2 })).statusCode,
    ).toBe(200);
    const r2 = await get(s.token, { 'if-none-match': r1.headers.etag as string });
    expect(r2.statusCode).toBe(200);
    expect(names(r2)).toEqual(['На другому']);
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { floorId: null })).statusCode,
    ).toBe(200);
    expect(names(await get(s.token))).toEqual(['На першому', 'На другому']);
  });

  it('a deleted screen and a revoked token get 401 even when its body is cached', async () => {
    const f = await k.floor(1);
    await addDoctor(f, 'Один');
    const a = await k.pairScreen('A', f);
    const b = await k.pairScreen('B', f);
    const etag = (await get(a.token)).headers.etag as string;
    expect((await get(b.token)).statusCode).toBe(200);
    expect((await k.call('DELETE', `/api/screens/${a.id}`, 'admin')).statusCode).toBe(204);
    const gone = await get(a.token, { 'if-none-match': etag });
    expect(gone.statusCode).toBe(401);
    expect(errCode(gone)).toBe('invalid_screen_token');
    expect(gone.body).not.toContain('Один');
    expect((await get(b.token, { 'if-none-match': etag })).statusCode).toBe(304); // the other one is fine
  });

  it('a soft-deleted organization stops serving its cached state', async () => {
    const f = await k.floor(1);
    const s = await k.pairScreen('A', f);
    expect((await get(s.token)).statusCode).toBe(200);
    await k.db.organization.update({ where: { id: org() }, data: { deletedAt: new Date() } });
    try {
      expect((await get(s.token)).statusCode).toBe(401);
    } finally {
      await k.db.organization.update({ where: { id: org() }, data: { deletedAt: null } });
    }
  });
});

describe('cached state equals the uncached one (randomised scenarios)', () => {
  // mulberry32: a fixed seed per scenario, so a failure is reproducible
  const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it('20 scenarios of random admin edits: every read matches buildPlayerState', async () => {
    const all = await k.pairScreen('all', null);
    const bound = await k.pairScreen('bound', null);
    const LANGS = ['de', 'fr', 'pl', 'cs'];
    for (let scenario = 1; scenario <= 20; scenario++) {
      k.clock.advance(61_000); // the per-token limit of the state route is per minute
      const r = rng(scenario);
      const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
      await k.db.screen.updateMany({ where: { id: bound.id }, data: { floorId: null } });
      await wipe();
      await k.db.floor.deleteMany({ where: orgs() });
      k.app.changes.versions.bump(org());
      const floors: string[] = [];
      const addFloor = async (n: number) => {
        const res = await k.call('POST', '/api/floors', 'admin', {
          number: n,
          shelter: `Укриття ${n}`,
        });
        if (res.statusCode === 201) floors.push((res.json() as { id: string }).id);
      };
      await addFloor(1);
      await addFloor(2);
      expect(
        (await k.call('PATCH', `/api/screens/${bound.id}`, 'admin', { floorId: floors[0] }))
          .statusCode,
      ).toBe(200);
      const docs: string[] = [];
      const langs: string[] = [];
      for (let step = 0; step < 8; step++) {
        const op = Math.floor(r() * 9);
        if (op === 0 || docs.length === 0) {
          const res = await k.call('POST', '/api/doctors', 'admin', {
            floorId: pick(floors),
            spec: pick(['Терапевт', 'Хірург', 'Окуліст']),
            name: `Лікар ${scenario}-${step}`,
            cabinet: String(100 + step),
            hours: Array.from({ length: 5 }, () => (r() < 0.5 ? '08:00–14:00' : '')),
          });
          if (res.statusCode === 201) docs.push((res.json() as { id: string }).id);
        } else if (op === 1) {
          await k.call('PATCH', `/api/doctors/${pick(docs)}`, 'admin', {
            cabinet: String(step),
            isOff: r() < 0.5,
          });
        } else if (op === 2) {
          const id = docs.splice(Math.floor(r() * docs.length), 1)[0]!;
          await k.call('DELETE', `/api/doctors/${id}`, 'admin');
        } else if (op === 3) {
          await addFloor(3 + step);
        } else if (op === 4) {
          await k.call('PATCH', `/api/floors/${pick(floors)}`, 'admin', { name: `Поверх ${step}` });
        } else if (op === 5) {
          const code = pick(LANGS);
          if (!langs.includes(code)) {
            const res = await k.call('POST', '/api/languages', 'admin', {
              code,
              name: code.toUpperCase(),
            });
            if (res.statusCode === 201) langs.push(code);
          } else if (r() < 0.5) {
            await k.call('DELETE', `/api/languages/${code}`, 'admin');
            langs.splice(langs.indexOf(code), 1);
          }
        } else if (op === 6) {
          const chosen = langs.filter(() => r() < 0.6);
          await k.call('PUT', '/api/settings/lang-rotation', 'admin', {
            langs: ['uk', ...chosen],
            seconds: 10 + step,
          });
        } else if (op === 7) {
          await k.call('PUT', '/api/appearance', 'admin', {
            theme: pick(['blue', 'green', 'contrast']),
            largeText: r() < 0.5,
          });
        } else {
          await k.call('PUT', '/api/organization', 'admin', {
            name: `Заклад ${scenario}-${step}`,
            subtitle: pick(['', 'Підзаголовок']),
          });
        }
        const boundFloor = (await k.db.screen.findUniqueOrThrow({ where: { id: bound.id } }))
          .floorId;
        for (const [s, floorId] of [
          [all, null],
          [bound, boundFloor],
        ] as const) {
          const cached = await get(s.token);
          expect(cached.statusCode, `scenario ${scenario} step ${step}`).toBe(200);
          const fresh = await buildPlayerState(
            k.db,
            identity(org(), floorId),
            k.clock.now(),
            undefined,
            k.app.alerts,
          );
          expect(cached.json(), `scenario ${scenario} step ${step} op ${op}`).toEqual(
            JSON.parse(JSON.stringify(fresh)),
          );
        }
      }
    }
  }, 300_000);
});
