// Tasks 7.2-7.3: the poller against the REAL dev mock (/api/dev/queue-mock served by the app
// itself on a local port) and the real fetcher; scenario failures must never break the board.
import type { PlayerState } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClock, makeKit, type Kit } from '../screens/test-kit.js';
import type { QueueFetcher } from './fetcher.js';
import { fetchQueue } from './fetcher.js';
import { DEFAULT_MOCK_KEY } from './dev-mock.js';

let impl: QueueFetcher = fetchQueue;
const clock = makeClock();
let k: Kit;
let mock: string;
let f1: string;
let f2: string;
const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const org = () => k.ids.org;

beforeAll(async () => {
  k = await makeKit({
    prefix: 'qint',
    clock,
    app: { queue: { fetcher: (r) => impl(r), now: clock.now, timeoutMs: 500, maxPerMinute: 1000 } },
  });
  await k.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = k.app.server.address();
  mock = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/api/dev/queue-mock`;
}, 600_000);
beforeEach(async () => {
  impl = fetchQueue;
  await k.db.doctor.deleteMany({ where: orgs() });
  await k.db.settings.deleteMany({ where: orgs() });
  await k.reset();
  await k.app.queue.reload(org());
  await k.app.queue.reload(k.ids.other);
  f1 = await k.floor(1);
  f2 = await k.floor(2);
  const doc = (floorId: string, cabinet: string) =>
    k.db.doctor.create({
      data: {
        organizationId: org(),
        floorId,
        spec: 'Терапевт',
        name: `Лікар ${cabinet}`,
        cabinet,
        hours: ['08:00–14:00', '', '', '', ''],
      },
    });
  await doc(f1, '1');
  await doc(f1, '2');
  await doc(f2, '3');
  await doc(f2, '4'); // matches "Каб. 4"
  k.app.changes.versions.bump(org());
});
afterAll(async () => {
  await k.db.doctor.deleteMany({ where: orgs() });
  await k.db.settings.deleteMany({ where: orgs() });
  await k.close();
});

const save = (over: Record<string, unknown> = {}, query = 'tick=0', who = 'admin') =>
  k.call('PUT', '/api/settings/queue', who, {
    enabled: true,
    url: `${mock}?${query}`,
    intervalSec: 10,
    listField: '',
    ticketField: 'ticket',
    cabinetField: 'cabinet',
    ...over,
  });
const state = async (token: string) => {
  const r = await k.player('GET', '/api/player/state', { token });
  expect(r.statusCode).toBe(200);
  return r.json() as PlayerState;
};
const version = () => k.app.changes.versions.get(org());
const poll = async () => {
  await k.app.queue.pollNow(org());
  k.app.changes.publisher.flush();
};
const tickets = (s: PlayerState) => s.queue?.calls.map((c) => c.ticket);

describe('the mock itself', () => {
  it('needs the Bearer key; a wrong key is 401', async () => {
    const url = `${mock}?tick=0`;
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, { headers: { authorization: 'Bearer nope' } })).status).toBe(401);
    expect(
      (await fetch(url, { headers: { authorization: `Bearer ${DEFAULT_MOCK_KEY}` } })).status,
    ).toBe(200);
  });
  it('is public like the other dev helpers but every format and tick is deterministic', async () => {
    const h = { authorization: `Bearer ${DEFAULT_MOCK_KEY}` };
    const root = (await (await fetch(`${mock}?tick=0`, { headers: h })).json()) as unknown[];
    const nested = (await (await fetch(`${mock}?tick=0&format=nested`, { headers: h })).json()) as {
      data: { calls: unknown[] };
    };
    expect(nested.data.calls).toEqual(root);
    const moved = await (await fetch(`${mock}?tick=1`, { headers: h })).json();
    expect(moved).not.toEqual(root);
  });
});

describe('polling and the player state', () => {
  it('no queue key in the state while the queue is off', async () => {
    const s = await k.pairScreen('A', f1);
    expect((await state(s.token)).queue).toBeUndefined();
  });

  it('header auth, normalisation and per-floor filtering (floor 1, floor 2, all floors)', async () => {
    const [a, b, all] = [
      await k.pairScreen('a', f1),
      await k.pairScreen('b', f2),
      await k.pairScreen('all', null),
    ];
    expect((await save({}, 'tick=0', 'admin')).statusCode).toBe(200);
    // no key yet: the mock answers 401
    await poll();
    expect(k.app.queue.statusFor(org())).toMatchObject({
      status: 'down',
      lastError: { kind: 'unauthorized', httpStatus: 401 },
    });
    expect((await state(a.token)).queue).toMatchObject({ ok: false, calls: [] });
    // the key is set (same origin, so it is saved with the address)
    expect((await save({ apiKey: DEFAULT_MOCK_KEY })).json().keySet).toBe(true);
    await poll();
    expect(k.app.queue.statusFor(org())).toMatchObject({
      status: 'ok',
      consecutiveErrors: 0,
      callsCount: 3,
    });
    // tick 0: A100 -> 1, A101 -> 2, A102 -> 3
    expect((await state(a.token)).queue).toMatchObject({
      ok: true,
      calls: [
        { ticket: 'A100', cabinet: '1' },
        { ticket: 'A101', cabinet: '2' },
      ],
    });
    expect((await state(b.token)).queue?.calls).toEqual([{ ticket: 'A102', cabinet: '3' }]);
    expect(tickets(await state(all.token))).toEqual(['A100', 'A101', 'A102']);
    // tick 3: A103 -> "Каб. 4" matches the doctor of cabinet 4 on floor 2
    await save({}, 'tick=3');
    await poll();
    expect((await state(b.token)).queue?.calls).toEqual([{ ticket: 'A103', cabinet: 'Каб. 4' }]);
  });

  it('other formats and field paths: nested list, other names, dotted paths', async () => {
    const all = await k.pairScreen('all', null);
    await save({ apiKey: DEFAULT_MOCK_KEY, listField: 'data.calls' }, 'tick=0&format=nested');
    await poll();
    expect(tickets(await state(all.token))).toEqual(['A100', 'A101', 'A102']);
    await save(
      { listField: 'items', ticketField: 'number', cabinetField: 'room' },
      'tick=0&format=alt',
    );
    await poll();
    expect(tickets(await state(all.token))).toEqual(['100', '101', '102']);
  });

  it('bumps the version ONLY when the calls change (no churn of the state cache)', async () => {
    const s = await k.pairScreen('a', f1);
    await save({ apiKey: DEFAULT_MOCK_KEY });
    await poll();
    const before = await k.player('GET', '/api/player/state', { token: s.token });
    const v = version();
    for (let i = 0; i < 3; i++) await poll();
    expect(version()).toBe(v);
    const same = await k.player('GET', '/api/player/state', {
      token: s.token,
      headers: { 'if-none-match': before.headers.etag as string },
    });
    expect(same.statusCode).toBe(304);
    await save({}, 'tick=1');
    const v2 = version();
    await poll();
    expect(version()).toBeGreaterThan(v2);
    const changed = await k.player('GET', '/api/player/state', {
      token: s.token,
      headers: { 'if-none-match': before.headers.etag as string },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.headers.etag).not.toBe(before.headers.etag);
  });

  it('turning the queue off removes the block at once', async () => {
    const s = await k.pairScreen('a', f1);
    await save({ apiKey: DEFAULT_MOCK_KEY });
    await poll();
    expect((await state(s.token)).queue?.ok).toBe(true);
    await save({ enabled: false });
    expect((await state(s.token)).queue).toBeUndefined();
    expect(k.app.queue.statusFor(org()).status).toBe('off');
  });

  it('organizations are isolated: the other clinic never sees these calls', async () => {
    await save({ apiKey: DEFAULT_MOCK_KEY });
    await poll();
    const otherFloor = await k.floor(1, k.ids.other);
    const o = await k.pairScreen('o', otherFloor).catch(() => null);
    void o;
    expect(k.app.queue.playerQueue(k.ids.other, null)).toBeUndefined();
  });
});

describe('errors never break the board', () => {
  const SCENARIOS: [string, string][] = [
    ['429', 'rate_limited'],
    ['500', 'http_error'],
    ['garbage', 'not_json'],
    ['huge', 'too_large'],
    ['redirect', 'redirect'],
    ['gzip', 'not_json'],
    ['hang', 'timeout'],
  ];
  it.each(SCENARIOS)(
    'scenario %s -> kind %s, schedule intact, ok=false after 3 failures',
    async (scenario, kind) => {
      const s = await k.pairScreen('a', f1);
      await save({ apiKey: DEFAULT_MOCK_KEY });
      await poll(); // one good poll: calls are held through a glitch
      expect((await state(s.token)).queue?.calls).toHaveLength(2);
      await save({}, `tick=0&scenario=${scenario}`);
      await save({}, `tick=0&scenario=${scenario}`); // same source: nothing restarts
      // a fresh source after the save: the held calls are gone, so poll once good, then break it
      await poll();
      const st = k.app.queue.statusFor(org());
      expect(st.lastError?.kind).toBe(kind);
      expect(JSON.stringify(st)).not.toContain('boom');
      // the board still answers with its doctors, whatever the queue does
      const body = await state(s.token);
      expect(body.doctors.map((d) => d.cabinet).sort()).toEqual(['1', '2']);
      expect(body.queue).toMatchObject({ ok: false, calls: [] });
      for (let i = 0; i < 3; i++) await poll();
      expect((await state(s.token)).queue).toMatchObject({ ok: false, calls: [] });
      expect(k.app.queue.statusFor(org()).consecutiveErrors).toBeGreaterThanOrEqual(3);
    },
    30_000,
  );

  it('a glitch keeps the last good calls; the 3rd failure in a row drops them', async () => {
    const s = await k.pairScreen('a', f1);
    await save({ apiKey: DEFAULT_MOCK_KEY });
    await poll();
    const good = await state(s.token);
    expect(good.queue?.ok).toBe(true);
    impl = async () => ({ kind: 'error', error: { kind: 'timeout' } });
    await poll();
    expect(k.app.queue.statusFor(org()).status).toBe('degraded');
    expect((await state(s.token)).queue).toEqual(good.queue); // updatedAt unchanged too
    await poll();
    expect((await state(s.token)).queue?.ok).toBe(true);
    await poll();
    expect((await state(s.token)).queue).toMatchObject({ ok: false, calls: [] });
    // recovery
    impl = fetchQueue;
    await poll();
    expect((await state(s.token)).queue).toMatchObject({ ok: true });
    expect(k.app.queue.statusFor(org())).toMatchObject({ status: 'ok', consecutiveErrors: 0 });
  });

  it('a wrong list path is bad_shape (and a 200 with no list does not wipe the schedule)', async () => {
    const s = await k.pairScreen('a', f1);
    await save({ apiKey: DEFAULT_MOCK_KEY, listField: 'nope' });
    await poll();
    expect(k.app.queue.statusFor(org()).lastError?.kind).toBe('bad_shape');
    expect((await state(s.token)).queue).toMatchObject({ ok: false });
  });

  it('hostile content: control characters, XSS, huge lists and pollution attempts', async () => {
    const all = await k.pairScreen('all', null);
    await save({ apiKey: DEFAULT_MOCK_KEY });
    const evil = [
      { ticket: '<script>alert(1)</script>'.repeat(10), cabinet: '1‮\u0000' },
      { ticket: 'A'.repeat(1_000_000), cabinet: '2' },
      { ticket: { toString: 'x' }, cabinet: '3' },
      ...Array.from({ length: 5000 }, (_, i) => ({ ticket: `T${i}`, cabinet: '1' })),
      JSON.parse('{"ticket":"P","cabinet":"1","__proto__":{"polluted":true}}'),
    ];
    impl = async () => ({ kind: 'ok', json: evil, httpStatus: 200 });
    await poll();
    const q = (await state(all.token)).queue!;
    expect(q.calls.length).toBeLessThanOrEqual(20);
    for (const c of q.calls) {
      expect(c.ticket.length).toBeLessThanOrEqual(20);
      expect(c.cabinet).toBe(c.cabinet.replace(/\p{Cc}|\p{Cf}/gu, ''));
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('scheduling', () => {
  it('the tick polls due organizations only, with jitter, and backs off on errors', async () => {
    await save({ apiKey: DEFAULT_MOCK_KEY, intervalSec: 10 });
    let n = 0;
    impl = async () => {
      n++;
      return { kind: 'ok', json: [], httpStatus: 200 };
    };
    await k.app.queue.tick();
    await k.app.queue.idle();
    expect(n).toBe(1); // due at once after the save
    clock.advance(5_000);
    await k.app.queue.tick();
    await k.app.queue.idle();
    expect(n).toBe(1); // not due before the interval (minus jitter)
    clock.advance(6_500); // 11.5 s > 10 s + 10 %
    await k.app.queue.tick();
    await k.app.queue.idle();
    expect(n).toBe(2);
    // errors back off: 10 s, 20 s, 40 s ...
    impl = async () => {
      n++;
      return { kind: 'error', error: { kind: 'http_error', httpStatus: 500 } };
    };
    for (let i = 0; i < 3; i++) {
      clock.advance(12_000 * 2 ** i);
      await k.app.queue.tick();
      await k.app.queue.idle();
    }
    expect(n).toBe(5);
    const next = Date.parse(k.app.queue.statusFor(org()).nextAttemptAt!);
    expect(next - clock.now()).toBeGreaterThan(30_000); // third failure: ~40 s
    clock.advance(5_000);
    await k.app.queue.tick();
    await k.app.queue.idle();
    expect(n).toBe(5); // still backing off
  });

  it('429 honours Retry-After', async () => {
    await save({ apiKey: DEFAULT_MOCK_KEY, intervalSec: 5 });
    impl = async () => ({
      kind: 'error',
      error: { kind: 'rate_limited', httpStatus: 429, retryAfterSec: 120 },
    });
    await k.app.queue.pollNow(org());
    const wait = Date.parse(k.app.queue.statusFor(org()).nextAttemptAt!) - clock.now();
    expect(wait).toBeGreaterThanOrEqual(108_000); // 120 s -10 % jitter at most
  });

  it('a settings save while a request is in flight: the stale answer is dropped', async () => {
    await save({ apiKey: DEFAULT_MOCK_KEY });
    let release: () => void = () => undefined;
    impl = () =>
      new Promise((resolve) => {
        release = () =>
          resolve({ kind: 'ok', json: [{ ticket: 'OLD', cabinet: '1' }], httpStatus: 200 });
      });
    const running = k.app.queue.pollNow(org());
    await vi.waitFor(() => expect(release).not.toBe(undefined));
    await save({}, 'tick=5'); // another address: a new source
    release();
    await running;
    expect(k.app.queue.playerQueue(org(), null)).toMatchObject({ ok: false, calls: [] });
  });

  it('TTL: held calls are dropped after max(3 intervals, 60 s) even if polls keep failing slowly', async () => {
    const s = await k.pairScreen('a', f1);
    await save({ apiKey: DEFAULT_MOCK_KEY, intervalSec: 10 });
    await poll();
    expect((await state(s.token)).queue?.ok).toBe(true);
    impl = async () => ({ kind: 'error', error: { kind: 'timeout' } });
    await poll(); // failure 1: calls kept
    expect((await state(s.token)).queue?.ok).toBe(true);
    const v = version();
    clock.advance(59_000);
    await k.app.queue.tick();
    await k.app.queue.idle();
    expect((await state(s.token)).queue?.ok).toBe(true); // 59 s: still inside the TTL
    clock.advance(2_000); // 61 s after the last good answer
    await k.app.queue.tick();
    await k.app.queue.idle();
    expect(version()).toBeGreaterThan(v);
    expect((await state(s.token)).queue).toMatchObject({ ok: false, calls: [] });
  });

  it('a call whose cabinet is unusable never reaches a floor screen', async () => {
    const s = await k.pairScreen('a', f1);
    await save({ apiKey: DEFAULT_MOCK_KEY });
    impl = async () => ({
      kind: 'ok',
      httpStatus: 200,
      json: [
        { ticket: 'X1', cabinet: '№' },
        { ticket: 'X2', cabinet: '1' },
      ],
    });
    await poll();
    expect((await state(s.token)).queue?.calls).toEqual([{ ticket: 'X2', cabinet: '1' }]);
  });

  it('manual checks share the budget and have their own concurrency cap', async () => {
    await save({ apiKey: DEFAULT_MOCK_KEY });
    const releases: (() => void)[] = [];
    impl = () =>
      new Promise((resolve) => {
        releases.push(() => resolve({ kind: 'ok', json: [], httpStatus: 200 }));
      });
    const a = k.app.queue.check(org());
    const b = k.app.queue.check(org());
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    const c = await k.app.queue.check(org());
    expect(c).toMatchObject({ ok: false, error: { kind: 'throttled' } });
    releases.forEach((r) => r());
    await Promise.all([a, b]);
  });

  it('the cap of requests per minute postpones, never drops', async () => {
    let fetched = 0;
    const capClock = makeClock();
    const cap = await makeKit({
      prefix: 'qcap',
      clock: capClock,
      app: {
        queue: {
          now: capClock.now,
          fetcher: async () => {
            fetched++;
            return { kind: 'ok', json: [], httpStatus: 200 };
          },
          maxPerMinute: 2,
        },
      },
    });
    const ids = [cap.ids.org, cap.ids.other];
    try {
      for (const who of ['admin', 'other']) {
        await cap.call('PUT', '/api/settings/queue', who, {
          enabled: true,
          url: 'http://127.0.0.1:9/x',
          intervalSec: 5,
          listField: '',
          ticketField: 'ticket',
          cabinetField: 'cabinet',
        });
      }
      const step = async (ms: number) => {
        cap.clock.advance(ms);
        await cap.app.queue.tick();
        await cap.app.queue.idle();
      };
      await step(0);
      expect(fetched).toBe(2);
      await step(6_000); // both due again, but 2 requests were made in the last minute
      expect(fetched).toBe(2);
      await step(6_000);
      expect(fetched).toBe(2);
      await step(60_000); // the window moved: both are polled (postponed, not dropped)
      expect(fetched).toBe(4);
    } finally {
      await cap.db.settings.deleteMany({ where: { organizationId: { in: ids } } });
      await cap.close();
    }
  });

  it('nothing starts after stop()', async () => {
    await save({ apiKey: DEFAULT_MOCK_KEY });
    let n = 0;
    impl = async () => {
      n++;
      return { kind: 'ok', json: [], httpStatus: 200 };
    };
    await k.app.queue.stop();
    clock.advance(60_000);
    await k.app.queue.tick();
    await k.app.queue.idle();
    expect(n).toBe(0);
  });
});

describe('a deleted client', () => {
  it('is not put back into polling by a reload', async () => {
    await save();
    expect(k.app.queue.statusFor(org()).status).not.toBe('off');
    await k.db.organization.update({ where: { id: org() }, data: { deletedAt: new Date() } });
    try {
      await k.app.queue.reload(org());
      expect(k.app.queue.statusFor(org()).status).toBe('off');
    } finally {
      await k.db.organization.update({ where: { id: org() }, data: { deletedAt: null } });
    }
  });
});
