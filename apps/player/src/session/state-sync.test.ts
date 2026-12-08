import type { PlayerState } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StateResult } from './api.js';
import { createStateSync } from './state-sync.js';

const STATE = { serverTime: 'x' } as unknown as PlayerState;
const fresh = (etag = 'W/"1"'): StateResult => ({ ok: true, data: STATE, etag });
const NOT_MODIFIED: StateResult = { ok: true, notModified: true };
const fail = (status: number, code: string | null = null, retryAfterSec: number | null = null) =>
  ({ ok: false, status, code, retryAfterSec }) as const;

let fetchState: ReturnType<typeof vi.fn<(etag: string | null) => Promise<StateResult>>>;
let ev: string[];
let rnd: number;

function make() {
  return createStateSync({
    fetchState,
    random: () => rnd,
    onState: (_s, etag) => ev.push(`state:${etag}`),
    onFresh: () => ev.push('fresh'),
    onFailure: (r) => ev.push(`fail:${r.status}`),
    onRevoked: () => ev.push('revoked'),
  });
}
const t = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-05T10:00:00Z'));
  ev = [];
  rnd = 0;
  fetchState = vi.fn(async () => NOT_MODIFIED);
});
afterEach(() => vi.useRealTimers());

describe('first read and ETag', () => {
  it('start fetches at once and resolves when it is done', async () => {
    fetchState.mockResolvedValueOnce(fresh('W/"a"'));
    const s = make();
    await s.start();
    expect(ev).toEqual(['state:W/"a"', 'fresh']);
    s.stop();
  });

  it('sends the ETag of the held state (If-None-Match) and a 304 changes nothing', async () => {
    fetchState.mockResolvedValueOnce(fresh('W/"a"'));
    const s = make();
    await s.start();
    s.setSocketUp(false);
    await t(30_001);
    expect(fetchState).toHaveBeenLastCalledWith('W/"a"');
    expect(ev).toEqual(['state:W/"a"', 'fresh', 'fresh']);
    s.stop();
  });
});

describe('polling', () => {
  it('socket down: polls every 30 s', async () => {
    const s = make();
    await s.start();
    await t(30_001);
    await t(30_001);
    await t(30_001);
    expect(fetchState).toHaveBeenCalledTimes(4);
    s.stop();
  });

  it('socket up: no 30 s poll, only the 5 minute safety poll', async () => {
    const s = make();
    await s.start();
    s.setSocketUp(true);
    await t(4 * 60_000 + 59_000);
    expect(fetchState).toHaveBeenCalledTimes(1);
    await t(1_001);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('a socket that drops goes back to the 30 s poll', async () => {
    const s = make();
    await s.start();
    s.setSocketUp(true);
    await t(60_000);
    s.setSocketUp(false);
    await t(29_000);
    expect(fetchState).toHaveBeenCalledTimes(1);
    await t(1_001);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('a hidden tab with a healthy socket stops the safety poll; showing it re-reads', async () => {
    const s = make();
    await s.start();
    s.setSocketUp(true);
    s.setVisible(false);
    await t(15 * 60_000);
    expect(fetchState).toHaveBeenCalledTimes(1);
    s.setVisible(true);
    await t(1);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('a hidden tab without a socket keeps polling (the baseline)', async () => {
    const s = make();
    await s.start();
    s.setVisible(false);
    await t(30_001);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('poke (online event) re-reads at once', async () => {
    const s = make();
    await s.start();
    await t(5_000);
    s.poke();
    await t(0);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.stop();
  });
});

describe('notifications', () => {
  it('a new version triggers one fetch after 0-1000 ms; the same version does not', async () => {
    const s = make();
    await s.start();
    s.setSocketUp(true);
    await t(10_000);
    rnd = 0.5;
    s.notify(10);
    await t(499);
    expect(fetchState).toHaveBeenCalledTimes(1);
    await t(1);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.notify(10);
    s.notify(10);
    await t(10_000);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.notify(11);
    await t(1_000);
    expect(fetchState).toHaveBeenCalledTimes(3);
    s.stop();
  });

  it('a burst of versions is coalesced: one fetch, at least 2 s after the previous one', async () => {
    const s = make();
    await s.start(); // fetch at t=0
    s.setSocketUp(true);
    s.notify(1);
    s.notify(2);
    s.notify(3);
    await t(1_999);
    expect(fetchState).toHaveBeenCalledTimes(1);
    await t(1);
    expect(fetchState).toHaveBeenCalledTimes(2);
    await t(10_000);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('a notification during a fetch schedules exactly one follow-up', async () => {
    let release!: (r: StateResult) => void;
    const s = make();
    await s.start();
    s.setSocketUp(true);
    await t(5_000);
    fetchState.mockImplementationOnce(() => new Promise((r) => (release = r)));
    s.notify(1);
    await t(0);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.notify(2);
    s.notify(3);
    release(fresh('W/"b"'));
    await t(2_000);
    expect(fetchState).toHaveBeenCalledTimes(3);
    await t(20_000);
    expect(fetchState).toHaveBeenCalledTimes(3);
    s.stop();
  });

  it('a failed fetch after a notification is retried (the version is not lost)', async () => {
    const s = make();
    await s.start();
    s.setSocketUp(true);
    await t(5_000);
    fetchState.mockResolvedValueOnce(fail(0));
    s.notify(1);
    await t(1);
    expect(ev).toContain('fail:0');
    await t(2_500); // retryDelay(0) with random 0 = 2.5 s
    expect(fetchState).toHaveBeenCalledTimes(3);
    s.stop();
  });
});

describe('failures', () => {
  it('401 invalid_screen_token reports revocation and stops fetching', async () => {
    fetchState.mockResolvedValueOnce(fail(401, 'invalid_screen_token'));
    const s = make();
    await s.start();
    expect(ev).toEqual(['revoked']);
    await t(120_000);
    expect(fetchState).toHaveBeenCalledTimes(1);
    s.stop();
  });

  it('429 waits for Retry-After and does not hammer', async () => {
    fetchState.mockResolvedValueOnce(fail(429, 'rate_limited', 90));
    const s = make();
    await s.start();
    s.setSocketUp(false);
    s.notify(5);
    await t(89_000);
    expect(fetchState).toHaveBeenCalledTimes(1);
    await t(1_000);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('repeated failures back off, success resets', async () => {
    fetchState.mockResolvedValue(fail(503));
    rnd = 1;
    const s = make();
    await s.start(); // fail 1 -> retry in 5 s
    await t(5_001);
    expect(fetchState).toHaveBeenCalledTimes(2);
    await t(10_001); // fail 2 -> 10 s... but never beyond the 30 s poll
    expect(fetchState).toHaveBeenCalledTimes(3);
    fetchState.mockResolvedValue(NOT_MODIFIED);
    await t(20_100);
    expect(fetchState).toHaveBeenCalledTimes(4);
    await t(30_100);
    expect(fetchState).toHaveBeenCalledTimes(5);
    s.stop();
  });

  it('a throwing fetch does not break the loop', async () => {
    fetchState.mockRejectedValueOnce(new Error('boom'));
    const s = make();
    await s.start();
    s.setSocketUp(false);
    await t(30_001);
    expect(fetchState.mock.calls.length).toBeGreaterThanOrEqual(2);
    s.stop();
  });
});

// Task 9.2: after an outage the failure back-off (up to 30 s) must not outlive the outage once the
// socket speaks again, or a change or an alert waits for it although the socket is up.
describe('a socket message during the failure back-off', () => {
  /** Reads fail until the back-off is at its longest, then the server is back. */
  async function backedOff(failure = fail(0)) {
    rnd = 1;
    fetchState.mockResolvedValue(failure);
    const s = make();
    await s.start();
    s.notify(1);
    await t(120_000);
    // Right after a failed read: the whole back-off is ahead.
    const n = fetchState.mock.calls.length;
    while (fetchState.mock.calls.length === n) await t(100);
    fetchState.mockClear();
    fetchState.mockResolvedValue(NOT_MODIFIED);
    return s;
  }

  it.each([
    ['a new version', 2],
    ['the version whose read had failed', 1],
  ])('%s is read within the jitter (and the 2 s gap)', async (_name, version) => {
    const s = await backedOff();
    s.setSocketUp(true);
    s.notify(version);
    await t(2_000);
    expect(fetchState).toHaveBeenCalledTimes(1);
    s.stop();
  });

  it('is spread by the jitter: not at once', async () => {
    const s = await backedOff();
    await t(5_000);
    s.notify(2);
    await t(999);
    expect(fetchState).not.toHaveBeenCalled();
    await t(2);
    expect(fetchState).toHaveBeenCalledTimes(1);
    s.stop();
  });

  it('a message during a read that then fails is not left to the back-off either', async () => {
    const s = await backedOff();
    let finish!: (r: StateResult) => void;
    fetchState.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    s.notify(2);
    await t(3_000);
    s.notify(3);
    finish(fail(502));
    await t(2_100);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('a 429 is waited out all the same', async () => {
    const s = await backedOff(fail(429, null, 60));
    s.notify(2);
    await t(59_000);
    expect(fetchState).not.toHaveBeenCalled();
    s.stop();
  });

  it('once a read succeeds the same version reads nothing again', async () => {
    const s = await backedOff();
    s.setSocketUp(true);
    s.notify(2);
    await t(5_000);
    s.notify(2);
    await t(5_000);
    expect(fetchState).toHaveBeenCalledTimes(1);
    s.stop();
  });
});

describe('offline / online events', () => {
  it('while the browser is offline nothing is fetched; going online re-reads once', async () => {
    const s = make();
    await s.start();
    s.setOnline(false);
    s.notify(1);
    await t(120_000);
    expect(fetchState).toHaveBeenCalledTimes(1);
    s.setOnline(true);
    await t(1);
    expect(fetchState).toHaveBeenCalledTimes(2);
    await t(30_001);
    expect(fetchState).toHaveBeenCalledTimes(3);
    s.stop();
  });
});

describe('resume reads are spread and never fire at boot', () => {
  it('the initial visible/online flags (boot) read nothing', async () => {
    const s = make();
    await s.start();
    s.setVisible(true);
    s.setOnline(true);
    await t(10_000);
    expect(fetchState).toHaveBeenCalledTimes(1);
    s.stop();
  });

  it('online and tab-shown reads are spread over 0-3 s (a hospital resumes together)', async () => {
    rnd = 0.999;
    const s = make();
    await s.start();
    s.setOnline(false);
    s.setOnline(true);
    await t(2_900);
    expect(fetchState).toHaveBeenCalledTimes(1);
    await t(200);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.setVisible(false);
    await t(5_000);
    s.setVisible(true);
    await t(2_900);
    expect(fetchState).toHaveBeenCalledTimes(2);
    await t(200);
    expect(fetchState).toHaveBeenCalledTimes(3);
    s.stop();
  });

  it('poke (the 4000 re-read) is immediate', async () => {
    rnd = 0.999;
    const s = make();
    await s.start();
    await t(2_100);
    s.poke();
    await t(1);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.stop();
  });
});

describe('refresh (a dead socket was dropped)', () => {
  it('one conditional read after 0-1 s of jitter, coalesced, and not a second one from the poll', async () => {
    rnd = 0.5;
    const s = make();
    await s.start();
    await t(10_000);
    s.setSocketUp(true);
    await t(1_000);
    s.setSocketUp(false); // the poll is now armed 30 s ahead
    s.refresh();
    s.refresh();
    await t(499);
    expect(fetchState).toHaveBeenCalledTimes(1);
    await t(1);
    expect(fetchState).toHaveBeenCalledTimes(2);
    await t(29_000); // the poll that setSocketUp(false) armed would have fired by now
    expect(fetchState).toHaveBeenCalledTimes(2);
    await t(1_100);
    expect(fetchState).toHaveBeenCalledTimes(3);
    s.stop();
  });
});

describe('teardown', () => {
  it('stop leaves no timer and ignores a fetch that finishes afterwards', async () => {
    let release!: (r: StateResult) => void;
    fetchState.mockImplementationOnce(() => new Promise((r) => (release = r)));
    const s = make();
    const first = s.start();
    s.stop();
    release(fresh());
    await first;
    expect(ev).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    s.notify(1);
    s.poke();
    s.setSocketUp(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop after activity clears poll and fetch timers', async () => {
    const s = make();
    await s.start();
    s.notify(1);
    s.setSocketUp(true);
    s.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('edge cases', () => {
  it('going offline cancels a read that is already scheduled by a notification', async () => {
    rnd = 0.9;
    const s = make();
    await s.start();
    s.setSocketUp(true);
    await t(5_000);
    s.notify(1); // read due in ~450 ms
    s.setOnline(false);
    await t(60_000);
    expect(fetchState).toHaveBeenCalledTimes(1);
    s.stop();
  });

  it('never two reads in flight: a notification during a slow read waits for it', async () => {
    let release!: (r: StateResult) => void;
    const s = make();
    await s.start();
    s.setSocketUp(true);
    await t(5_000);
    fetchState.mockImplementationOnce(() => new Promise((r) => (release = r)));
    s.notify(1);
    await t(10);
    expect(fetchState).toHaveBeenCalledTimes(2);
    s.notify(2);
    await t(10_000); // the first read is still pending
    expect(fetchState).toHaveBeenCalledTimes(2);
    release(NOT_MODIFIED);
    await t(2_100);
    expect(fetchState).toHaveBeenCalledTimes(3);
    s.stop();
  });
});
