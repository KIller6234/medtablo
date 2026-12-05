// Eviction policy of the unauthenticated-socket cap (finding LOW2 of the 5.1b verification).
import { describe, expect, it } from 'vitest';
import { createAdmission } from './admission.js';
import { DEFAULT_WS_LIMITS } from './limits.js';

const make = (perProcessUnauth: number) =>
  createAdmission(
    { ...DEFAULT_WS_LIMITS, perProcessUnauth, perIpUnauth: 100, perIpLive: 100, perIpPerMin: 1e6 },
    () => 0,
  );
const handle = (name: string, evicted: string[]) => ({ evict: () => void evicted.push(name) });

describe('eviction of unauthenticated sockets at the process cap', () => {
  it('takes the oldest socket of the IP bucket that holds the most of them', () => {
    const evicted: string[] = [];
    const a = make(4);
    // honest 1.1.1.1 first (oldest), then the attacker 9.9.9.9 with three
    expect(a.admit('1.1.1.1', handle('honest', evicted)).ok).toBe(true);
    for (const n of ['x1', 'x2', 'x3']) a.admit('9.9.9.9', handle(n, evicted));
    expect(a.admit('2.2.2.2', handle('newcomer', evicted)).ok).toBe(true);
    expect(evicted).toEqual(['x1']); // not the globally oldest ('honest')
  });

  it('never evicts a socket whose auth lookup is in flight', () => {
    const evicted: string[] = [];
    const a = make(2);
    const h1 = handle('busy', evicted);
    a.admit('1.1.1.1', h1);
    a.admit('1.1.1.1', handle('idle', evicted));
    a.pin('1.1.1.1', h1);
    expect(a.admit('3.3.3.3', handle('new', evicted)).ok).toBe(true);
    expect(evicted).toEqual(['idle']);
  });

  it('refuses the newcomer (503) when every unauthenticated socket is mid-authentication', () => {
    const evicted: string[] = [];
    const a = make(1);
    const h = handle('busy', evicted);
    a.admit('1.1.1.1', h);
    a.pin('1.1.1.1', h);
    const v = a.admit('2.2.2.2', handle('new', evicted));
    expect(v).toMatchObject({ ok: false, status: 503 });
    expect(evicted).toEqual([]);
    expect(a.stats().unauthenticated).toBe(1); // the refused one was not counted
  });

  it('counts pinned sockets until they authenticate or leave', () => {
    const a = make(5);
    const h = handle('a', []);
    a.admit('1.1.1.1', h);
    a.pin('1.1.1.1', h);
    expect(a.stats().unauthenticated).toBe(1);
    a.authenticated('1.1.1.1', h);
    expect(a.stats().unauthenticated).toBe(0);
    const g = handle('b', []);
    a.admit('1.1.1.1', g);
    a.pin('1.1.1.1', g);
    a.release('1.1.1.1', true, g);
    expect(a.stats()).toMatchObject({ unauthenticated: 0 });
  });
});
