// Independent test-engineer tests (mutation survivors of the 7.1-7.3 first pass): every case here
// was a mutant that the original suite did not kill. Real DB + app kit, a stubbed network.
import type { PlayerState } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClock, makeKit, type Kit } from '../screens/test-kit.js';
import type { QueueFetcher, QueueFetchRequest } from './fetcher.js';
import { createQueueService } from './service.js';
import { DEV_POLICY } from './ssrf.js';
import { listQueueConfigs } from './unscoped.js';
import { createKeyVault } from './vault.js';

const clock = makeClock();
let k: Kit;
let impl: QueueFetcher;
let seen: QueueFetchRequest[];
let f1: string;
const org = () => k.ids.org;
const URL_OK = 'http://127.0.0.1:9/q';
const KEY = 'edge-key-0123456789';
const ok = (json: unknown): ReturnType<QueueFetcher> =>
  Promise.resolve({ kind: 'ok', json, httpStatus: 200 });
const err = (kind: string, extra: object = {}): ReturnType<QueueFetcher> =>
  Promise.resolve({ kind: 'error', error: { kind: kind as never, ...extra } });

beforeAll(async () => {
  k = await makeKit({
    prefix: 'qedge',
    clock,
    app: {
      queue: {
        fetcher: (r) => {
          seen.push(r);
          return impl(r);
        },
        now: clock.now,
        timeoutMs: 500,
        maxPerMinute: 1000,
        policy: DEV_POLICY,
      },
    },
  });
}, 600_000);
beforeEach(async () => {
  seen = [];
  impl = () => ok([]);
  await k.db.doctor.deleteMany({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } });
  await k.db.settings.deleteMany({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } });
  await k.reset();
  await k.app.queue.reload(org());
  f1 = await k.floor(1);
  k.app.changes.versions.bump(org());
});
afterAll(async () => {
  await k.db.doctor.deleteMany({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } });
  await k.db.settings.deleteMany({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } });
  await k.close();
});

const save = (over: Record<string, unknown> = {}) =>
  k.call('PUT', '/api/settings/queue', 'admin', {
    enabled: true,
    url: URL_OK,
    intervalSec: 10,
    listField: '',
    ticketField: 'ticket',
    cabinetField: 'cabinet',
    apiKey: KEY,
    ...over,
  });
const doc = (cabinet: string, floorId: string | null = f1) =>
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
const state = async (token: string) =>
  (await k.player('GET', '/api/player/state', { token, bumpFirst: true })).json() as PlayerState;
const poll = () => k.app.queue.pollNow(org());

describe('floor filter edge cases', () => {
  it('a doctor «Каб. 12» matches the call «12» (both sides are normalised)', async () => {
    await doc('Каб. 12');
    const s = await k.pairScreen('a', f1);
    impl = () => ok([{ ticket: 'A1', cabinet: '12' }]);
    await save();
    await poll();
    expect((await state(s.token)).queue?.calls).toEqual([{ ticket: 'A1', cabinet: '12' }]);
  });

  it('a call whose cabinet normalises to nothing never reaches a floor, even if a doctor has such a cabinet', async () => {
    await doc('№');
    await doc('7');
    const s = await k.pairScreen('a', f1);
    const all = await k.pairScreen('all', null);
    impl = () =>
      ok([
        { ticket: 'EMPTY', cabinet: '#' },
        { ticket: 'SEVEN', cabinet: '7' },
      ]);
    await save();
    await poll();
    expect((await state(s.token)).queue?.calls.map((c) => c.ticket)).toEqual(['SEVEN']);
    expect((await state(all.token)).queue?.calls.map((c) => c.ticket)).toEqual(['SEVEN']); // dropped at extraction, for every screen
  });
});

describe('what the board sees over time', () => {
  it('updatedAt is the time of the last CHANGE: identical polls minutes apart do not move it', async () => {
    await doc('1');
    const s = await k.pairScreen('a', f1);
    impl = () => ok([{ ticket: 'A1', cabinet: '1' }]);
    await save();
    await poll();
    const first = (await state(s.token)).queue!.updatedAt;
    clock.advance(5 * 60_000);
    await poll();
    clock.advance(5 * 60_000);
    await poll();
    expect((await state(s.token)).queue!.updatedAt).toBe(first);
    impl = () => ok([{ ticket: 'A2', cabinet: '1' }]);
    await poll();
    expect((await state(s.token)).queue!.updatedAt).not.toBe(first);
  });

  it('a 401 after good polls drops the calls AT ONCE and waits at least ~27 s', async () => {
    await doc('1');
    const s = await k.pairScreen('a', f1);
    impl = () => ok([{ ticket: 'A1', cabinet: '1' }]);
    await save({ intervalSec: 5 });
    await poll();
    expect((await state(s.token)).queue?.calls).toHaveLength(1);
    impl = () => err('unauthorized', { httpStatus: 401 });
    await poll();
    expect((await state(s.token)).queue).toMatchObject({ ok: false, calls: [] });
    const wait = Date.parse(k.app.queue.statusFor(org()).nextAttemptAt!) - clock.now();
    expect(wait).toBeGreaterThanOrEqual(27_000); // definitive: 30 s minimum, -10 % jitter
  });

  it('the backoff after many failures is capped at 5 minutes (+10 % jitter)', async () => {
    await save({ intervalSec: 30 });
    impl = () => err('http_error', { httpStatus: 500 });
    for (let i = 0; i < 12; i++) await poll();
    const wait = Date.parse(k.app.queue.statusFor(org()).nextAttemptAt!) - clock.now();
    expect(wait).toBeLessThanOrEqual(330_000);
    expect(wait).toBeGreaterThanOrEqual(270_000);
  });

  it('a new, shorter interval re-times the next poll instead of waiting out the old one', async () => {
    await save({ intervalSec: 30 });
    await poll();
    const before = Date.parse(k.app.queue.statusFor(org()).nextAttemptAt!) - clock.now();
    expect(before).toBeGreaterThanOrEqual(27_000);
    await save({ intervalSec: 5, apiKey: undefined });
    const after = Date.parse(k.app.queue.statusFor(org()).nextAttemptAt!) - clock.now();
    expect(after).toBeLessThanOrEqual(5_500);
  });
});

describe('the poller itself', () => {
  it('never runs two requests for one organization at once', async () => {
    await save();
    let n = 0;
    let release: () => void = () => undefined;
    impl = () => {
      n++;
      return new Promise((resolve) => {
        release = () => resolve({ kind: 'ok', json: [], httpStatus: 200 });
      });
    };
    const a = poll();
    await vi.waitFor(() => expect(n).toBe(1));
    await poll(); // second attempt while the first is in flight: ignored
    expect(n).toBe(1);
    release();
    await a;
  });

  it('an unreadable key means no request at all (never an unauthenticated one)', async () => {
    await save();
    const row = await k.db.settings.findFirstOrThrow({ where: { organizationId: org() } });
    await k.db.settings.updateMany({
      where: { organizationId: org() },
      data: { queue: { ...(row.queue as object), keyEnc: 'v2.deadbeef.AAAA.AAAA.AAAA' } },
    });
    await k.app.queue.reload(org());
    seen = [];
    await poll();
    expect(seen).toHaveLength(0);
    expect(k.app.queue.statusFor(org()).lastError?.kind).toBe('key_unreadable');
  });

  it('disabling announces the change to the boards (changes.touch)', async () => {
    await save();
    await poll();
    const touch = vi.spyOn(k.app.changes, 'touch');
    await save({ enabled: false, apiKey: undefined });
    expect(touch).toHaveBeenCalledWith(org());
    touch.mockRestore();
  });

  it('a request that finishes after the source changed does not announce anything', async () => {
    await save();
    let release: () => void = () => undefined;
    impl = () =>
      new Promise((resolve) => {
        release = () =>
          resolve({ kind: 'ok', json: [{ ticket: 'OLD', cabinet: '1' }], httpStatus: 200 });
      });
    const running = poll();
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    await save({ url: 'http://127.0.0.1:9/other' });
    const touch = vi.spyOn(k.app.changes, 'touch');
    release();
    await running;
    expect(touch).not.toHaveBeenCalled();
    touch.mockRestore();
  });

  it('«Перевірити зараз» sends the SAVED key, and spends the request budget', async () => {
    await save();
    seen = [];
    await k.call('POST', '/api/settings/queue/check', 'admin', {});
    expect(seen).toHaveLength(1);
    expect(seen[0]!.key).toBe(KEY);
    expect(seen[0]!.url).toBe(URL_OK);
    // a service with a budget of 2 requests per minute over the same database
    const small = createQueueService({
      db: k.db,
      changes: k.app.changes,
      vault: k.app.queueVault,
      policy: DEV_POLICY,
      fetcher: () => ok([]),
      now: clock.now,
      maxPerMinute: 2,
    });
    expect((await small.check(org())).ok).toBe(true);
    expect((await small.check(org())).ok).toBe(true);
    expect((await small.check(org())).error?.kind).toBe('throttled');
  });

  it('soft-deleted organizations are never polled', async () => {
    await save();
    expect((await listQueueConfigs(k.db, [org()])).map((r) => r.organizationId)).toEqual([org()]);
    await k.db.organization.update({ where: { id: org() }, data: { deletedAt: new Date() } });
    try {
      expect(await listQueueConfigs(k.db, [org()])).toEqual([]);
    } finally {
      await k.db.organization.update({ where: { id: org() }, data: { deletedAt: null } });
    }
  });
});

describe('scheduler limits (stubbed database, many organizations)', () => {
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `stub${i}`,
      settings: {
        queue: {
          enabled: true,
          url: URL_OK,
          intervalSec: 5,
          listField: '',
          ticketField: 'ticket',
          cabinetField: 'cabinet',
        },
      },
    }));
  const stub = (n: number) => ({ organization: { findMany: async () => rows(n) } }) as never;

  it('at most 4 requests run at once, the rest wait for the next tick', async () => {
    let running = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const svc = createQueueService({
      db: stub(10),
      changes: { touch() {} },
      vault: createKeyVault(undefined),
      policy: DEV_POLICY,
      now: clock.now,
      fetcher: () => {
        running++;
        peak = Math.max(peak, running);
        return new Promise((resolve) =>
          gates.push(() => {
            running--;
            resolve({ kind: 'ok', json: [], httpStatus: 200 });
          }),
        );
      },
    });
    await svc.tick();
    expect(peak).toBeLessThanOrEqual(4);
    expect(gates.length).toBe(4);
    gates.splice(0).forEach((g) => g());
    await svc.idle();
    await svc.stop();
  });

  it('nothing is applied or announced after stop(), even by a request still in flight', async () => {
    const touched: string[] = [];
    let release: () => void = () => undefined;
    const svc = createQueueService({
      db: stub(1),
      changes: { touch: (id) => void touched.push(id) },
      vault: createKeyVault(undefined),
      policy: DEV_POLICY,
      now: clock.now,
      fetcher: () =>
        new Promise((resolve) => {
          release = () =>
            resolve({ kind: 'ok', json: [{ ticket: 'X', cabinet: '1' }], httpStatus: 200 });
        }),
    });
    await svc.tick();
    await vi.waitFor(() => expect(release).not.toBe(undefined));
    const stopping = svc.stop();
    release();
    await stopping;
    expect(touched).toEqual([]);
    expect(svc.playerQueue('stub0', null)).toMatchObject({ ok: false, calls: [] });
  });
});
