// R2.2 (ADR 0039): what is written to the database, and when. Pure logic over an in-memory store
// and a fake clock: no database, no provider.
import { describe, expect, it, vi } from 'vitest';
import {
  CONFIRM_EVERY_MS,
  RESTORE_MAX_AGE_MS,
  createAlertStateKeeper,
  type AlertStateStore,
  type StoredAlertState,
  type WatchedRegion,
} from './state-keeper.js';

const T0 = Date.UTC(2026, 11, 17, 10, 0, 0);
const MIN = 60_000;

function memoryStore(initial: StoredAlertState[] = []) {
  const rows = new Map(initial.map((r) => [r.regionId, { ...r }]));
  const calls = { load: 0, save: 0, remove: 0 };
  const fail = { load: false, save: false, remove: false };
  const saved: StoredAlertState[][] = [];
  const store: AlertStateStore = {
    async load() {
      calls.load++;
      if (fail.load) throw new Error('db down');
      return [...rows.values()].map((r) => ({ ...r }));
    },
    async save(batch) {
      calls.save++;
      if (fail.save) throw new Error('db down');
      saved.push(batch.map((r) => ({ ...r })));
      for (const r of batch) rows.set(r.regionId, { ...r });
    },
    async remove(ids) {
      calls.remove++;
      if (fail.remove) throw new Error('db down');
      for (const id of ids) rows.delete(id);
    },
  };
  return { store, rows, calls, fail, saved };
}

const row = (over: Partial<StoredAlertState> = {}): StoredAlertState => ({
  regionId: '22',
  status: 'R',
  startedAt: T0 - 10 * MIN,
  startedSource: 'provider',
  lastConfirmedAt: T0 - 2 * MIN,
  ...over,
});
const seen = (regionId: string, status: WatchedRegion['status'], startedAt: number | null = null) =>
  ({ regionId, status, startedAt }) satisfies WatchedRegion;

function make(initial: StoredAlertState[] = [], over: { confirmEveryMs?: number } = {}) {
  const mem = memoryStore(initial);
  let now = T0;
  const log = { warn: vi.fn(), info: vi.fn() };
  const keeper = createAlertStateKeeper({
    store: mem.store,
    now: () => now,
    log,
    ...over,
  });
  return {
    ...mem,
    keeper,
    log,
    tick: (ms: number) => (now += ms),
    at: () => now,
  };
}

describe('restore', () => {
  it('returns what was confirmed within the trust window, with the stored start times', async () => {
    const k = make([
      row({ regionId: '22', status: 'R', startedAt: T0 - 50 * MIN, lastConfirmedAt: T0 - 5 * MIN }),
      row({ regionId: '27', status: 'Y', startedSource: 'detected' }),
    ]);
    const restored = (await k.keeper.restore()).fresh;
    expect(restored.map((r) => [r.regionId, r.status, r.startedAt])).toEqual([
      ['22', 'R', T0 - 50 * MIN],
      ['27', 'Y', T0 - 10 * MIN],
    ]);
  });

  it('a row confirmed longer ago than the trust window is stale: not restored', async () => {
    const k = make([
      row({ regionId: '22', lastConfirmedAt: T0 - RESTORE_MAX_AGE_MS - 1 }),
      row({ regionId: '27', lastConfirmedAt: T0 - RESTORE_MAX_AGE_MS }),
    ]);
    const r = await k.keeper.restore();
    expect(r.fresh.map((x) => x.regionId)).toEqual(['27']);
    expect(r.stale.map((x) => x.regionId)).toEqual(['22']);
  });

  it('a row confirmed in the future (a clock set back) is not trusted blindly: restored, never longer-lived', async () => {
    const k = make([row({ lastConfirmedAt: T0 + 10 * MIN })]);
    expect((await k.keeper.restore()).fresh).toHaveLength(1);
  });

  it('a stale row is removed from the database with the first observation', async () => {
    const k = make([row({ regionId: '22', lastConfirmedAt: T0 - 2 * 3_600_000 })]);
    await k.keeper.restore();
    await k.keeper.idle(); // removed already at restore: nobody waits for a poll to clean up
    expect(k.rows.has('22')).toBe(false);
  });

  it('a database that cannot be read restores nothing and does not throw', async () => {
    const k = make([row()]);
    k.fail.load = true;
    expect(await k.keeper.restore()).toEqual({ fresh: [], stale: [] });
    expect(k.log.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(k.log.warn.mock.calls)).not.toContain('db down');
  });

  it('a row with a status the code never writes is ignored', async () => {
    const k = make([row({ status: 'X' as never })]);
    expect(await k.keeper.restore()).toEqual({ fresh: [], stale: [] });
  });
});

describe('writes only on a change, confirmations at most every N seconds', () => {
  it('an alert that begins is written at once, with the provider start time', async () => {
    const k = make();
    await k.keeper.restore();
    k.keeper.observe([seen('22', 'R', T0 - 3 * MIN)]);
    await k.keeper.idle();
    expect(k.rows.get('22')).toEqual({
      regionId: '22',
      status: 'R',
      startedAt: T0 - 3 * MIN,
      startedSource: 'provider',
      lastConfirmedAt: T0,
    });
  });

  it('without a provider time the start is the first detection, and it stays that', async () => {
    const k = make();
    await k.keeper.restore();
    k.keeper.observe([seen('22', 'Y')]);
    await k.keeper.idle();
    expect(k.rows.get('22')).toMatchObject({ startedAt: T0, startedSource: 'detected' });
    k.tick(10 * MIN);
    k.keeper.observe([seen('22', 'R')]); // level change, still no provider time
    await k.keeper.idle();
    expect(k.rows.get('22')).toMatchObject({
      status: 'R',
      startedAt: T0,
      startedSource: 'detected',
      lastConfirmedAt: T0 + 10 * MIN,
    });
  });

  it('a provider time that appears later replaces the detection time', async () => {
    const k = make();
    await k.keeper.restore();
    k.keeper.observe([seen('22', 'Y')]);
    k.tick(30_000);
    k.keeper.observe([seen('22', 'Y', T0 - 4 * MIN)]);
    await k.keeper.idle();
    expect(k.rows.get('22')).toMatchObject({ startedAt: T0 - 4 * MIN, startedSource: 'provider' });
  });

  it('a provider time in the future is cut to now', async () => {
    const k = make();
    await k.keeper.restore();
    k.keeper.observe([seen('22', 'R', T0 + 5 * MIN)]);
    await k.keeper.idle();
    expect(k.rows.get('22')!.startedAt).toBe(T0);
  });

  it('the same state seen every 30 s does not touch the database more than once per interval', async () => {
    const k = make();
    await k.keeper.restore();
    const writesBefore = () => k.calls.save;
    k.keeper.observe([seen('22', 'R', T0 - MIN)]);
    await k.keeper.idle();
    expect(writesBefore()).toBe(1);
    // one hour of polls every 30 s
    for (let i = 0; i < 120; i++) {
      k.tick(30_000);
      k.keeper.observe([seen('22', 'R', T0 - MIN)]);
      await k.keeper.idle();
    }
    const expected = 1 + Math.floor((60 * MIN - 1) / CONFIRM_EVERY_MS);
    expect(k.calls.save).toBeLessThanOrEqual(expected + 1);
    expect(k.calls.save).toBeGreaterThan(1); // but it IS confirmed from time to time
    expect(k.rows.get('22')!.lastConfirmedAt).toBeGreaterThan(T0 + 55 * MIN - CONFIRM_EVERY_MS);
  });

  it('no alert anywhere: no writes at all', async () => {
    const k = make();
    await k.keeper.restore();
    for (let i = 0; i < 50; i++) {
      k.tick(30_000);
      k.keeper.observe([seen('22', 'N'), seen('141', 'N')]);
      await k.keeper.idle();
    }
    expect(k.calls.save + k.calls.remove).toBe(0);
  });

  it('the confirmation interval is configurable', async () => {
    const k = make([], { confirmEveryMs: 30_000 });
    await k.keeper.restore();
    k.keeper.observe([seen('22', 'R')]);
    k.tick(30_000);
    k.keeper.observe([seen('22', 'R')]);
    await k.keeper.idle();
    expect(k.calls.save).toBe(2);
  });

  it('a final flush (shutdown) writes the latest confirmation even inside the interval', async () => {
    const k = make();
    await k.keeper.restore();
    k.keeper.observe([seen('22', 'R')]);
    await k.keeper.idle();
    k.tick(40_000);
    k.keeper.observe([seen('22', 'R')]);
    await k.keeper.idle();
    expect(k.rows.get('22')!.lastConfirmedAt).toBe(T0);
    await k.keeper.flush({ final: true });
    expect(k.rows.get('22')!.lastConfirmedAt).toBe(T0 + 40_000);
  });

  it('a final flush does not renew a row nobody confirmed in this process', async () => {
    const k = make([row({ lastConfirmedAt: T0 - 5 * MIN })]);
    await k.keeper.restore();
    await k.keeper.flush({ final: true });
    expect(k.rows.get('22')!.lastConfirmedAt).toBe(T0 - 5 * MIN);
  });
});

describe('the end of an alert', () => {
  it('a row goes after TWO quiet polls in a row (one empty answer is not an all-clear)', async () => {
    const k = make();
    await k.keeper.restore();
    k.keeper.observe([seen('22', 'R')]);
    await k.keeper.idle();
    k.keeper.observe([seen('22', 'N')]);
    await k.keeper.idle();
    expect(k.rows.has('22')).toBe(true);
    k.keeper.observe([seen('22', 'R')]); // it was a glitch: the counter starts over
    k.keeper.observe([seen('22', 'N')]);
    await k.keeper.idle();
    expect(k.rows.has('22')).toBe(true);
    k.keeper.observe([seen('22', 'N')]);
    await k.keeper.idle();
    expect(k.rows.has('22')).toBe(false);
  });

  it('a restored row goes after the FIRST quiet poll (it ended while the server was down)', async () => {
    const k = make([row()]);
    await k.keeper.restore();
    k.keeper.observe([seen('22', 'N')]);
    await k.keeper.idle();
    expect(k.rows.has('22')).toBe(false);
  });

  it('a restored row that the first poll confirms stays and is refreshed', async () => {
    const k = make([row({ lastConfirmedAt: T0 - 20 * MIN })]);
    await k.keeper.restore();
    k.keeper.observe([seen('22', 'R')]);
    await k.keeper.idle();
    expect(k.rows.get('22')).toMatchObject({ lastConfirmedAt: T0, startedAt: T0 - 10 * MIN });
  });

  it('a region nobody watches any more is dropped', async () => {
    const k = make();
    await k.keeper.restore();
    k.keeper.observe([seen('22', 'R'), seen('27', 'Y')]);
    await k.keeper.idle();
    k.keeper.observe([seen('27', 'Y')]);
    await k.keeper.idle();
    expect([...k.rows.keys()]).toEqual(['27']);
  });

  it('a new alert after an end is a new episode with a new start time', async () => {
    const k = make();
    await k.keeper.restore();
    k.keeper.observe([seen('22', 'R', T0 - MIN)]);
    k.keeper.observe([seen('22', 'N')]);
    k.keeper.observe([seen('22', 'N')]);
    await k.keeper.idle();
    expect(k.rows.size).toBe(0);
    k.tick(20 * MIN);
    k.keeper.observe([seen('22', 'Y')]);
    await k.keeper.idle();
    expect(k.rows.get('22')).toMatchObject({ startedAt: T0 + 20 * MIN, startedSource: 'detected' });
  });
});

describe('review fixes of R2.2', () => {
  it('L2: a stored start later than now (clock set back) is cut to now, in the result and in the row it keeps', async () => {
    const k = make([row({ startedAt: T0 + 3_600_000, lastConfirmedAt: T0 - MIN })]);
    const r = await k.keeper.restore();
    expect(r.fresh[0]!.startedAt).toBe(T0);
    k.keeper.observe([seen('22', 'R')]);
    await k.keeper.idle();
    expect(k.rows.get('22')!.startedAt).toBe(T0);
  });

  it('L4: a provider start time never moves forward (a later alert ending must not rewrite the row)', async () => {
    const k = make();
    await k.keeper.restore();
    k.keeper.observe([seen('22', 'R', T0 - 10 * MIN)]);
    await k.keeper.idle();
    const saves = k.calls.save;
    k.tick(30_000);
    k.keeper.observe([seen('22', 'R', T0 - 2 * MIN)]); // the earliest contributing alert ended
    await k.keeper.idle();
    expect(k.rows.get('22')!.startedAt).toBe(T0 - 10 * MIN);
    expect(k.calls.save).toBe(saves); // nothing to write
    k.keeper.observe([seen('22', 'R', T0 - 20 * MIN)]); // an earlier time is accepted
    await k.keeper.idle();
    expect(k.rows.get('22')!.startedAt).toBe(T0 - 20 * MIN);
  });

  it('M2: a quiet status in a partly read answer is not evidence: a restored row stays', async () => {
    const k = make([row()]);
    await k.keeper.restore();
    k.keeper.observe([seen('22', 'N')], { partial: true });
    await k.keeper.idle();
    expect(k.rows.has('22')).toBe(true);
    k.keeper.observe([seen('22', 'N')]);
    await k.keeper.idle();
    expect(k.rows.has('22')).toBe(false);
  });

  it('L6: failing() tells whether the last attempt to talk to the database failed', async () => {
    const k = make();
    await k.keeper.restore();
    expect(k.keeper.failing()).toBe(false);
    k.fail.save = true;
    k.keeper.observe([seen('22', 'R')]);
    await k.keeper.idle();
    expect(k.keeper.failing()).toBe(true);
    k.fail.save = false;
    k.keeper.observe([seen('22', 'R')]);
    await k.keeper.idle();
    expect(k.keeper.failing()).toBe(false);
  });
});

describe('a failing database never breaks the poller', () => {
  it('observe does not throw, the failure is logged once per 5 minutes, and the write is retried', async () => {
    const k = make();
    await k.keeper.restore();
    k.fail.save = true;
    expect(() => k.keeper.observe([seen('22', 'R')])).not.toThrow();
    await k.keeper.idle();
    k.tick(30_000);
    k.keeper.observe([seen('22', 'R')]);
    await k.keeper.idle();
    expect(k.rows.size).toBe(0);
    expect(k.log.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(k.log.warn.mock.calls)).not.toContain('db down');
    k.fail.save = false;
    k.tick(30_000);
    k.keeper.observe([seen('22', 'R')]);
    await k.keeper.idle();
    expect(k.rows.get('22')).toMatchObject({ status: 'R' }); // the state was kept in memory
  });

  it('flush itself never rejects', async () => {
    const k = make();
    await k.keeper.restore();
    k.fail.save = true;
    k.fail.remove = true;
    k.keeper.observe([seen('22', 'R')]);
    await expect(k.keeper.flush({ final: true })).resolves.toBeUndefined();
  });

  it('a database that was down at boot is read before the first write, so stale rows are cleaned', async () => {
    const k = make([row({ regionId: '99', lastConfirmedAt: T0 - 3 * 3_600_000 })]);
    k.fail.load = true;
    await k.keeper.restore();
    k.fail.load = false;
    k.keeper.observe([seen('22', 'R')]);
    await k.keeper.idle();
    expect([...k.rows.keys()]).toEqual(['22']);
  });

  it('two observations in a row make one write at a time (no overlapping saves)', async () => {
    const k = make();
    await k.keeper.restore();
    let running = 0;
    let max = 0;
    const save = k.store.save.bind(k.store);
    k.store.save = async (b) => {
      running++;
      max = Math.max(max, running);
      await new Promise((r) => setTimeout(r, 5));
      await save(b);
      running--;
    };
    k.keeper.observe([seen('22', 'R')]);
    k.keeper.observe([seen('22', 'Y')]);
    k.keeper.observe([seen('22', 'R')]);
    await k.keeper.idle();
    expect(max).toBe(1);
    expect(k.rows.get('22')!.status).toBe('R');
  });
});
