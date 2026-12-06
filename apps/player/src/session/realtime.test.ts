import { REALTIME_CLOSE } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRealtime, playerWsUrl, type SocketLike } from './realtime.js';

const TOKEN = `st_${'a'.repeat(43)}`;

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  closed: number | null | undefined;
  constructor(readonly url: string) {}
  send(d: string) {
    this.sent.push(d);
  }
  close(code?: number) {
    this.closed = code ?? null;
  }
  open() {
    this.onopen?.();
  }
  say(m: unknown) {
    this.onmessage?.({ data: typeof m === 'string' ? m : JSON.stringify(m) });
  }
  drop(code: number) {
    this.onclose?.({ code });
  }
}

let sockets: FakeSocket[];
let rnd: number;
let ev: string[];
let token: string | null;
let clockSkew: number | null; // when set, the manager's clock is this (timers fire late, clock lags)

function make() {
  const rt = createRealtime({
    url: 'wss://x.test/ws/player',
    getToken: () => token,
    makeSocket: (u) => {
      const s = new FakeSocket(u);
      sockets.push(s);
      return s;
    },
    random: () => rnd,
    now: () => clockSkew ?? Date.now(),
    onUp: () => ev.push('up'),
    onDown: () => ev.push('down'),
    onSilent: () => ev.push('silent'),
    onVersion: (v) => ev.push(`v${v}`),
    onRebind: () => ev.push('rebind'),
    onUnauthorized: () => ev.push('unauthorized'),
  });
  return rt;
}
const last = () => sockets[sockets.length - 1]!;
const hello = (s: FakeSocket, version = 5) => {
  s.open();
  s.say({ type: 'hello', v: 1, version });
};

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  ev = [];
  rnd = 0;
  token = TOKEN;
  clockSkew = null;
});
afterEach(() => vi.useRealTimers());

describe('playerWsUrl', () => {
  it('follows the page origin: https -> wss, http -> ws, no token and no query', () => {
    expect(playerWsUrl({ protocol: 'https:', host: 'a.example' })).toBe(
      'wss://a.example/ws/player',
    );
    expect(playerWsUrl({ protocol: 'http:', host: 'localhost:5174' })).toBe(
      'ws://localhost:5174/ws/player',
    );
  });
});

describe('connection', () => {
  it('sends the token as the first message, never in the URL', () => {
    const rt = make();
    rt.start();
    const s = last();
    expect(s.url).not.toContain(TOKEN);
    expect(s.url).not.toContain('?');
    s.open();
    expect(JSON.parse(s.sent[0]!)).toEqual({ type: 'auth', token: TOKEN });
    expect(s.sent).toHaveLength(1);
  });

  it('is up only after hello; hello and changed deliver the version, junk is ignored', () => {
    make().start();
    const s = last();
    s.open();
    expect(ev).toEqual([]);
    s.say({ type: 'hello', v: 1, version: 7 });
    s.say({ type: 'changed', version: 8 });
    s.say('not json');
    s.say({ type: 'changed', version: -1 });
    s.say({ type: 'changed', version: 'x' });
    s.say({ type: 'surprise' });
    expect(ev).toEqual(['up', 'v7', 'v8']);
  });

  it('does not connect without a token', () => {
    token = null;
    make().start();
    expect(sockets).toHaveLength(0);
  });

  it('a socket that never says hello is dropped after 10 s and retried', () => {
    make().start();
    last().open();
    vi.advanceTimersByTime(10_000);
    expect(sockets[0]!.closed).toBe(1000);
    sockets[0]!.drop(1006);
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(2);
  });
});

describe('reconnect', () => {
  it('backs off with jitter; attempt grows while the socket never stays up', () => {
    make().start();
    last().drop(1006); // attempt 0: 1 s with random 0
    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    rnd = 0.999;
    last().drop(1006); // attempt 1: cap 2 s -> ~2 s
    vi.advanceTimersByTime(1_900);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(200);
    expect(sockets).toHaveLength(3);
  });

  it('resets the attempt only after the socket stayed up for 30 s', () => {
    rnd = 0.999;
    make().start();
    last().drop(1006);
    vi.advanceTimersByTime(5_000);
    hello(last());
    vi.advanceTimersByTime(5_000); // flapping: only 5 s up
    last().drop(1006);
    // attempt 1 (not reset): cap 2 s, not the 1-5 s of attempt 0
    vi.advanceTimersByTime(2_001);
    expect(sockets).toHaveLength(3);
    hello(last());
    vi.advanceTimersByTime(30_000);
    rnd = 0;
    last().drop(1006);
    vi.advanceTimersByTime(1_000); // back to attempt 0
    expect(sockets).toHaveLength(4);
  });

  it('reports down once per drop', () => {
    make().start();
    hello(last());
    last().drop(1006);
    expect(ev).toEqual(['up', 'v5', 'down']);
  });

  it('1013, 1011, 1001 and 4408 use the normal backoff and keep the token', () => {
    for (const code of [
      REALTIME_CLOSE.busy,
      REALTIME_CLOSE.internalError,
      REALTIME_CLOSE.goingAway,
      REALTIME_CLOSE.authTimeout,
    ]) {
      sockets = [];
      ev = [];
      const rt = make();
      rt.start();
      last().open();
      last().drop(code);
      expect(ev).not.toContain('unauthorized');
      vi.advanceTimersByTime(5_000);
      expect(sockets).toHaveLength(2);
      rt.stop();
    }
  });

  it('4429 waits 60 s or more (no hammering) and keeps the token', () => {
    make().start();
    last().open();
    last().drop(REALTIME_CLOSE.limit);
    vi.advanceTimersByTime(59_000);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1_000); // random 0: exactly 60 s, the jitter only adds
    expect(sockets).toHaveLength(2);
    expect(ev).not.toContain('unauthorized');
  });

  it('4000 reconnects at once, tells the owner to re-read, and does not count as a failure', () => {
    make().start();
    hello(last());
    ev.length = 0;
    last().drop(REALTIME_CLOSE.replaced);
    expect(ev).toEqual(['down', 'rebind']);
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
  });

  it('a 4000 loop (three within 10 s) falls back to the normal backoff', () => {
    rnd = 0.999;
    make().start();
    for (let i = 0; i < 3; i++) {
      last().open();
      last().drop(REALTIME_CLOSE.replaced);
      vi.advanceTimersByTime(500);
    }
    const n = sockets.length;
    last().drop(REALTIME_CLOSE.replaced);
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(n);
  });
});

describe('revocation', () => {
  it('4401 stops reconnecting and asks the owner to confirm', () => {
    const rt = make();
    rt.start();
    last().open();
    last().drop(REALTIME_CLOSE.unauthorized);
    expect(ev).toContain('unauthorized');
    vi.advanceTimersByTime(300_000);
    expect(sockets).toHaveLength(1);
    // the owner confirmed the token is still good: back to the backoff
    rt.retry();
    vi.advanceTimersByTime(5_000);
    expect(sockets).toHaveLength(2);
  });

  it('`revoked` then 4401 asks once only', () => {
    make().start();
    hello(last());
    last().say({ type: 'revoked' });
    last().drop(REALTIME_CLOSE.unauthorized);
    expect(ev.filter((e) => e === 'unauthorized')).toHaveLength(1);
  });
});

describe('half-open detection (a browser cannot see protocol pings)', () => {
  it('a tick delivers its version and counts as proof of life', () => {
    make().start();
    hello(last(), 5);
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(60_000);
      last().say({ type: 'tick', version: 5 + i });
    }
    expect(sockets).toHaveLength(1);
    expect(ev).toEqual(['up', 'v5', 'v5', 'v6', 'v7', 'v8', 'v9', 'v10']);
  });

  it('nothing for 70 s: the socket is abandoned, reported down and reconnected with backoff', () => {
    make().start();
    hello(last());
    const dead = last();
    vi.advanceTimersByTime(69_999);
    expect(sockets).toHaveLength(1);
    expect(ev).toEqual(['up', 'v5']);
    vi.advanceTimersByTime(1);
    expect(ev).toEqual(['up', 'v5', 'down', 'silent']);
    expect(dead.closed).toBe(1000);
    // the dead socket's own (late) events change nothing
    dead.say({ type: 'changed', version: 99 });
    dead.drop(1006);
    expect(ev).toEqual(['up', 'v5', 'down', 'silent']);
    vi.advanceTimersByTime(1_000); // attempt 0, random 0
    expect(sockets).toHaveLength(2);
  });

  it('every message restarts the 70 s watchdog', () => {
    make().start();
    hello(last());
    vi.advanceTimersByTime(60_000);
    last().say({ type: 'changed', version: 6 });
    vi.advanceTimersByTime(60_000);
    expect(ev).not.toContain('down');
    vi.advanceTimersByTime(10_000);
    expect(ev).toContain('down');
  });

  it('a socket stuck in CONNECTING (never opens) is dropped after 10 s and retried', () => {
    make().start();
    const stuck = last();
    vi.advanceTimersByTime(9_999);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(stuck.closed).toBe(1000);
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(2);
    expect(ev).toEqual([]); // it was never up
  });

  it('a socket that opens but never answers auth is dropped 10 s after the start', () => {
    make().start();
    last().open();
    vi.advanceTimersByTime(10_000);
    expect(sockets[0]!.closed).toBe(1000);
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(2);
  });

  it('nudge force-closes an up socket silent for 35 s or more and reconnects within 3 s', () => {
    rnd = 0.999;
    const rt = make();
    rt.start();
    hello(last());
    vi.advanceTimersByTime(34_000);
    rt.nudge(); // still plausible: ticks come every 25 s
    expect(ev).toEqual(['up', 'v5']);
    vi.advanceTimersByTime(2_000);
    rt.nudge();
    expect(ev).toEqual(['up', 'v5', 'down']);
    expect(sockets[0]!.closed).toBe(1000);
    vi.advanceTimersByTime(2_900);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(100);
    expect(sockets).toHaveLength(2);
  });

  it('nudge replaces a socket stuck in CONNECTING for 5 s or more, but not a fresh one', () => {
    rnd = 0;
    const rt = make();
    rt.start();
    vi.advanceTimersByTime(4_000);
    rt.nudge();
    expect(sockets[0]!.closed).toBeUndefined();
    vi.advanceTimersByTime(1_000);
    rt.nudge();
    expect(sockets[0]!.closed).toBe(1000);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
  });
});

describe('onSilent: only a watchdog abandon of an authenticated socket', () => {
  it('not for a connect-deadline abandon (never up)', () => {
    make().start();
    vi.advanceTimersByTime(10_000);
    expect(ev).toEqual([]);
  });
  it('not for an auth-reply timeout (opened, never said hello)', () => {
    make().start();
    last().open();
    vi.advanceTimersByTime(10_000);
    expect(ev).toEqual([]);
  });
  it('not for a nudge replacement, a normal close or a 4000/4429/1013 close', () => {
    const rt = make();
    rt.start();
    hello(last());
    vi.advanceTimersByTime(36_000);
    rt.nudge();
    expect(ev).toEqual(['up', 'v5', 'down']);
    for (const code of [1006, 1013, REALTIME_CLOSE.limit, REALTIME_CLOSE.replaced]) {
      ev.length = 0;
      vi.advanceTimersByTime(200_000);
      hello(last());
      last().drop(code);
      expect(ev).toEqual(
        code === REALTIME_CLOSE.replaced ? ['up', 'v5', 'down', 'rebind'] : ['up', 'v5', 'down'],
      );
    }
  });
  it('once per abandoned socket, after down', () => {
    make().start();
    hello(last());
    vi.advanceTimersByTime(70_000);
    expect(ev.filter((e) => e === 'silent')).toHaveLength(1);
    expect(ev.indexOf('down')).toBeLessThan(ev.indexOf('silent'));
  });
});

describe('guard timer firing late (sleep/wake)', () => {
  it('queued data found after a late timer keeps the socket: re-armed for the remainder', () => {
    make().start();
    const t0 = Date.now();
    hello(last());
    // 70 s of timer time passed, but the manager's clock says the last message was 20 s ago
    clockSkew = t0 + 20_000;
    vi.advanceTimersByTime(70_000);
    expect(ev).toEqual(['up', 'v5']);
    expect(sockets[0]!.closed).toBeUndefined();
    vi.advanceTimersByTime(49_999); // remainder: 50 s from the clock's point of view
    clockSkew = t0 + 69_999;
    expect(ev).not.toContain('down');
    clockSkew = t0 + 70_000;
    vi.advanceTimersByTime(1);
    expect(ev).toContain('down');
  });

  it('a message just before the deadline restarts the full watchdog', () => {
    make().start();
    hello(last());
    vi.advanceTimersByTime(69_999);
    last().say({ type: 'tick', version: 5 });
    vi.advanceTimersByTime(69_999);
    expect(ev).not.toContain('down');
    vi.advanceTimersByTime(1);
    expect(ev).toContain('down');
  });

  it('a late connect deadline with a socket that did open in time is also re-checked', () => {
    make().start();
    const t0 = Date.now();
    clockSkew = t0 + 3_000;
    vi.advanceTimersByTime(10_000);
    expect(sockets[0]!.closed).toBeUndefined();
    clockSkew = t0 + 10_000;
    vi.advanceTimersByTime(7_000);
    expect(sockets[0]!.closed).toBe(1000);
  });
});

describe('nudge never pushes an earlier reconnect out', () => {
  it('keeps a 4000 reconnect (500 ms) when a nudge would roll a later time', () => {
    rnd = 0.9;
    const rt = make();
    rt.start();
    hello(last());
    last().drop(REALTIME_CLOSE.replaced); // due in 450 ms
    rt.nudge(); // would roll 2700 ms
    vi.advanceTimersByTime(449);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
  });

  it('a second nudge (visibility + online) keeps the earlier of the two times', () => {
    rnd = 0.999;
    const rt = make();
    rt.start();
    last().drop(1006); // attempt 0: ~5 s
    rnd = 0.1;
    rt.nudge(); // 300 ms
    rnd = 0.9;
    rt.nudge(); // would be 2700 ms: ignored
    vi.advanceTimersByTime(299);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
  });

  it('an earlier nudge still shortens a long backoff', () => {
    rnd = 0.999;
    const rt = make();
    rt.start();
    last().drop(1006);
    rnd = 0.1;
    rt.nudge();
    vi.advanceTimersByTime(300);
    expect(sockets).toHaveLength(2);
  });
});

describe('no token', () => {
  it('counts as a failed attempt: the next wait follows the growing backoff', () => {
    rnd = 0.999;
    token = null;
    make().start(); // attempt 0: ~5 s
    vi.advanceTimersByTime(5_000); // still no token: next wait is attempt 1 (cap 2 s), not 1-5 s again
    token = TOKEN;
    vi.advanceTimersByTime(2_000);
    expect(sockets).toHaveLength(1);
  });
});

describe('teardown of a CONNECTING socket', () => {
  it('keeps a no-op error handler: a late async error event does not throw', () => {
    const rt = make();
    rt.start();
    const s = last(); // never opened: CONNECTING
    rt.stop();
    expect(s.closed).toBe(1000);
    expect(s.onerror).toBeTypeOf('function');
    expect(() => s.onerror?.()).not.toThrow();
    expect(s.onopen).toBeNull();
    expect(s.onmessage).toBeNull();
    expect(s.onclose).toBeNull();
  });

  it('abandoning a CONNECTING socket (connect deadline) keeps the handler too', () => {
    make().start();
    const s = last();
    vi.advanceTimersByTime(10_000);
    expect(() => s.onerror?.()).not.toThrow();
  });
});

describe('nudge, stop', () => {
  it('nudge (online event) reconnects a backed-off socket within 3 s (spread), once', () => {
    rnd = 0.999;
    const rt = make();
    rt.start();
    last().drop(1006);
    rt.nudge();
    rt.nudge();
    vi.advanceTimersByTime(2_900);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(100);
    expect(sockets).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(1); // only the new socket's connect guard: no second reconnect
  });

  it('nudge does not touch a healthy socket or a throttled/unauthorized one', () => {
    const rt = make();
    rt.start();
    hello(last());
    rt.nudge();
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(1);
    last().drop(REALTIME_CLOSE.limit);
    rt.nudge();
    vi.advanceTimersByTime(30_000);
    expect(sockets).toHaveLength(1);
  });

  it('stop closes the socket, clears every timer and stays silent afterwards', () => {
    const rt = make();
    rt.start();
    hello(last());
    const s = last();
    rt.stop();
    expect(s.closed).toBe(1000);
    expect(vi.getTimerCount()).toBe(0);
    ev.length = 0;
    s.say({ type: 'changed', version: 9 });
    s.drop(1006);
    expect(ev).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(sockets).toHaveLength(1);
  });

  it('stop in backoff leaves no timer', () => {
    const rt = make();
    rt.start();
    last().drop(1006);
    rt.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a throwing WebSocket constructor degrades to backoff', () => {
    let n = 0;
    const rt = createRealtime({
      url: 'wss://x/ws/player',
      getToken: () => TOKEN,
      makeSocket: () => {
        n++;
        throw new Error('blocked');
      },
      random: () => 0,
      onUp() {},
      onDown() {},
      onVersion() {},
      onRebind() {},
      onUnauthorized() {},
    });
    rt.start();
    vi.advanceTimersByTime(1_000);
    expect(n).toBe(2);
    rt.stop();
  });
});

describe('edge cases', () => {
  it('a stable socket resets the attempt: the next first retry spans 1-5 s, not the grown cap', () => {
    rnd = 0.999;
    make().start();
    last().drop(1006); // attempt 0 -> ~5 s
    vi.advanceTimersByTime(5_000);
    hello(last());
    vi.advanceTimersByTime(1_000);
    last().drop(1006); // attempt 1 (not stable yet) -> cap 2 s
    vi.advanceTimersByTime(2_000);
    hello(last());
    vi.advanceTimersByTime(30_000); // stable: counter back to zero
    const n = sockets.length;
    last().drop(1006); // attempt 0 again: 1 s + 0.999 * 4 s = ~5 s. A grown counter would cap at 4 s.
    vi.advanceTimersByTime(4_500);
    expect(sockets).toHaveLength(n);
    vi.advanceTimersByTime(600);
    expect(sockets).toHaveLength(n + 1);
  });

  it('a second hello on an open socket does not report "up" twice nor restart the stable timer', () => {
    make().start();
    hello(last(), 5);
    vi.advanceTimersByTime(20_000);
    last().say({ type: 'hello', v: 1, version: 6 }); // a misbehaving server
    expect(ev.filter((e) => e === 'up')).toHaveLength(1);
    vi.advanceTimersByTime(10_001); // 30 s after the FIRST hello: the counter resets there
    rnd = 0.999;
    last().drop(1006);
    vi.advanceTimersByTime(4_500);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(600);
    expect(sockets).toHaveLength(2);
  });

  it('a tick (not only changed) keeps the watchdog quiet for as long as ticks keep coming', () => {
    make().start();
    hello(last(), 5);
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(25_000);
      last().say({ type: 'tick', version: 5 });
    }
    expect(sockets).toHaveLength(1);
    expect(ev).not.toContain('down');
    // and the nudge sees a live socket (35 s rule counts from the last tick)
    vi.advanceTimersByTime(20_000);
    expect(last().closed).toBeUndefined();
  });
});
