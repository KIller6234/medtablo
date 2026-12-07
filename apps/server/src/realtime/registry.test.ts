import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConn, createRegistry, type SocketLike } from './registry.js';

class FakeSocket implements SocketLike {
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];
  closed: number[] = [];
  terminated = 0;
  pings = 0;
  /** Callbacks of `send` that the test completes by hand (a slow client). */
  callbacks: ((err?: Error) => void)[] = [];
  autoFlush = true;
  send(data: string, cb?: (err?: Error) => void): void {
    this.sent.push(data);
    if (!cb) return;
    if (this.autoFlush) cb();
    else this.callbacks.push(cb);
  }
  close(code?: number): void {
    this.closed.push(code ?? 1005);
    this.readyState = 2;
  }
  terminate(): void {
    this.terminated += 1;
    this.readyState = 3;
  }
  ping(): void {
    this.pings += 1;
  }
  flush(): void {
    this.callbacks.splice(0).forEach((cb) => cb());
  }
}
const conn = (reg: ReturnType<typeof createRegistry>, org: string, screen: string) => {
  const s = new FakeSocket();
  const c = createConn(s, screen, org);
  reg.add(c);
  return { s, c };
};
const msgs = (s: FakeSocket) => s.sent.map((m) => JSON.parse(m) as Record<string, unknown>);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('registry', () => {
  it('publish reaches only the sockets of that organization (no cross-tenant leak)', () => {
    const reg = createRegistry();
    const a1 = conn(reg, 'A', 's1');
    const a2 = conn(reg, 'A', 's2');
    const b = conn(reg, 'B', 's3');
    reg.publish('A', 42);
    expect(msgs(a1.s)).toEqual([{ type: 'changed', version: 42 }]);
    expect(msgs(a2.s)).toEqual([{ type: 'changed', version: 42 }]);
    expect(b.s.sent).toEqual([]);
    reg.publish('unknown', 1); // nobody: no error
  });

  it('hello carries the version', () => {
    const reg = createRegistry();
    const a = conn(reg, 'A', 's1');
    reg.hello(a.c, 7);
    expect(msgs(a.s)).toEqual([{ type: 'hello', v: 1, version: 7 }]);
  });

  it('per-screen cap: the oldest socket is evicted with 4000, the newest stays', () => {
    const reg = createRegistry({ perScreen: 2 });
    const one = conn(reg, 'A', 's');
    const two = conn(reg, 'A', 's');
    expect(reg.countScreen('s')).toBe(2);
    const three = conn(reg, 'A', 's');
    expect(one.s.closed).toEqual([4000]);
    expect(two.s.closed).toEqual([]);
    expect(three.s.closed).toEqual([]);
    expect(reg.countScreen('s')).toBe(2);
    expect(reg.countOrganization('A')).toBe(2);
    expect(reg.stats().sockets).toBe(2);
  });

  it('coalescing: while a message is in flight only the latest version is kept (no backlog)', () => {
    const reg = createRegistry();
    const a = conn(reg, 'A', 's1');
    a.s.autoFlush = false;
    for (let v = 1; v <= 50; v++) reg.publish('A', v);
    expect(a.s.sent).toHaveLength(1); // one in flight, 49 collapsed into "pending"
    a.s.flush();
    expect(msgs(a.s).map((m) => m.version)).toEqual([1, 50]);
    a.s.flush();
    expect(a.s.sent).toHaveLength(2); // nothing more to send
  });

  it('a socket over the buffer limit is terminated, not queued', () => {
    const reg = createRegistry({ maxBufferedBytes: 16 * 1024 });
    const slow = conn(reg, 'A', 's1');
    const ok = conn(reg, 'A', 's2');
    slow.s.bufferedAmount = 16 * 1024 + 1;
    reg.publish('A', 1);
    expect(slow.s.terminated).toBe(1);
    expect(slow.s.sent).toEqual([]);
    expect(msgs(ok.s)).toHaveLength(1);
  });

  it('a failed write terminates the socket', () => {
    const reg = createRegistry();
    const a = conn(reg, 'A', 's1');
    a.s.send = (_d, cb) => cb?.(new Error('EPIPE'));
    reg.publish('A', 1);
    expect(a.s.terminated).toBe(1);
  });

  it('closeScreen: revoked + 4401 for that screen only; the registry forgets it', () => {
    const reg = createRegistry();
    const a = conn(reg, 'A', 's1');
    const b = conn(reg, 'A', 's2');
    expect(reg.closeScreen('s1')).toBe(1);
    expect(msgs(a.s)).toEqual([{ type: 'revoked' }]);
    expect(a.s.closed).toEqual([4401]);
    expect(b.s.closed).toEqual([]);
    expect(reg.countScreen('s1')).toBe(0);
    reg.publish('A', 5);
    expect(a.s.sent).toHaveLength(1); // detached: no more notifications
    expect(reg.closeScreen('s1')).toBe(0);
  });

  it('closeScreenForRebind: 4000 and no revoked message', () => {
    const reg = createRegistry();
    const a = conn(reg, 'A', 's1');
    reg.closeScreenForRebind('s1');
    expect(a.s.sent).toEqual([]);
    expect(a.s.closed).toEqual([4000]);
  });

  it('closeOrganization closes every socket of it and leaves other organizations alone', () => {
    const reg = createRegistry();
    const a1 = conn(reg, 'A', 's1');
    const a2 = conn(reg, 'A', 's2');
    const b = conn(reg, 'B', 's3');
    expect(reg.closeOrganization('A')).toBe(2);
    for (const x of [a1, a2]) {
      expect(msgs(x.s)).toEqual([{ type: 'revoked' }]);
      expect(x.s.closed).toEqual([4401]);
    }
    expect(b.s.closed).toEqual([]);
    expect(reg.countOrganization('A')).toBe(0);
  });

  it('a peer that never answers the close frame is terminated after the grace period', () => {
    const reg = createRegistry({ closeGraceMs: 500 });
    const a = conn(reg, 'A', 's1');
    reg.closeScreen('s1');
    expect(a.s.terminated).toBe(0);
    vi.advanceTimersByTime(500);
    expect(a.s.terminated).toBe(1);
  });

  it('sweep pings, and terminates after 2 pings without a pong', () => {
    const reg = createRegistry({ maxMissedPongs: 2 });
    const a = conn(reg, 'A', 's1');
    const b = conn(reg, 'A', 's2');
    reg.sweep();
    reg.pong(b.c);
    reg.sweep();
    reg.pong(b.c);
    expect(a.s.pings).toBe(2);
    expect(a.s.terminated).toBe(0);
    reg.sweep(); // a has two unanswered pings
    expect(a.s.terminated).toBe(1);
    expect(b.s.terminated).toBe(0);
    expect(b.s.pings).toBe(3);
  });

  it('tick sends the current version of the socket organization to every socket, none without a sink', () => {
    const reg = createRegistry();
    const a = conn(reg, 'A', 's1');
    const b = conn(reg, 'B', 's2');
    reg.tick((org) => (org === 'A' ? 11 : 22));
    expect(a.s.sent.map((m) => JSON.parse(m))).toEqual([{ type: 'tick', version: 11 }]);
    expect(b.s.sent.map((m) => JSON.parse(m))).toEqual([{ type: 'tick', version: 22 }]);
  });

  it('a tick during a slow send keeps only the newest version (no backlog)', () => {
    const reg = createRegistry();
    const a = conn(reg, 'A', 's1');
    a.s.autoFlush = false;
    reg.publish('A', 5);
    reg.tick(() => 6);
    reg.tick(() => 7);
    expect(a.s.sent).toHaveLength(1);
    a.s.flush();
    expect(a.s.sent.map((m) => JSON.parse(m).version)).toEqual([5, 7]);
  });

  it('sweep terminates a socket whose buffer is over the limit', () => {
    const reg = createRegistry({ maxBufferedBytes: 100 });
    const a = conn(reg, 'A', 's1');
    a.s.bufferedAmount = 101;
    reg.sweep();
    expect(a.s.terminated).toBe(1);
  });

  it('closeAll sends 1001 to everyone', () => {
    const reg = createRegistry();
    const a = conn(reg, 'A', 's1');
    const b = conn(reg, 'B', 's2');
    reg.closeAll();
    expect(a.s.closed).toEqual([1001]);
    expect(b.s.closed).toEqual([1001]);
    expect(reg.stats().sockets).toBe(0);
  });
});
