import { describe, expect, it } from 'vitest';
import { createMemoryPairingStore, type StoreLimits } from './pairing-store.js';
import { WindowLimiter } from './window-limiter.js';

const LIMITS: StoreLimits = { ttlMs: 1000, globalLive: 3, ipLive: 2 };
const input = (n: number, ip = 'a') => ({
  tokenHash: `h${n}`,
  ipKey: ip,
  client: 'browser' as const,
  v: '1',
});
function make(limits = LIMITS) {
  let now = 0;
  return { store: createMemoryPairingStore(limits, () => now), at: (t: number) => (now = t) };
}

describe('pairing store', () => {
  it('claim hides the code from lookups but not from the owner token (a poll still sees pending)', () => {
    const { store } = make();
    const r = store.add(input(1));
    if (!r.ok) throw new Error('add failed');
    const { code } = r.entry;
    expect(store.claim(code)?.tokenHash).toBe('h1');
    expect(store.claim(code)).toBeUndefined();
    expect(store.byCode(code)).toBeUndefined();
    expect(store.byToken('h1')?.claimed).toBe(true);
    store.unclaim('h1');
    expect(store.byCode(code)?.tokenHash).toBe('h1');
    store.complete('h1');
    expect(store.byToken('h1')).toBeUndefined();
    expect(store.byCode(code)).toBeUndefined();
  });

  it('expires exactly at the TTL and frees the slot', () => {
    const { store, at } = make();
    const r = store.add(input(1));
    if (!r.ok) throw new Error('add failed');
    at(999);
    expect(store.byCode(r.entry.code)).toBeDefined();
    at(1000);
    expect(store.byCode(r.entry.code)).toBeUndefined();
    expect(store.size()).toBe(0);
  });

  it('a claimed entry survives the TTL while its insert is in flight, then expires normally', () => {
    const { store, at } = make();
    const r = store.add(input(1));
    if (!r.ok) throw new Error('add failed');
    store.claim(r.entry.code);
    at(999);
    expect(store.byToken('h1')).toBeDefined();
    at(1000); // TTL boundary
    expect(store.byToken('h1')).toBeDefined();
    expect(store.add(input(2, 'z')).ok).toBe(true); // a sweep does not drop it either
    expect(store.byToken('h1')).toBeDefined();
    store.complete('h1'); // the insert finished
    expect(store.byToken('h1')).toBeUndefined();
  });

  it('a failed insert after the TTL releases the claim and the entry expires at once', () => {
    const { store, at } = make();
    const r = store.add(input(1));
    if (!r.ok) throw new Error('add failed');
    store.claim(r.entry.code);
    at(1500);
    store.unclaim('h1');
    expect(store.byCode(r.entry.code)).toBeUndefined();
    expect(store.byToken('h1')).toBeUndefined();
  });

  it('caps live codes per IP and globally; expiry sweeps on add', () => {
    const { store, at } = make();
    expect(store.add(input(1)).ok).toBe(true);
    expect(store.add(input(2)).ok).toBe(true);
    expect(store.add(input(3))).toEqual({ ok: false, reason: 'ip_cap' });
    expect(store.add(input(4, 'b')).ok).toBe(true);
    expect(store.add(input(5, 'c'))).toEqual({ ok: false, reason: 'busy' });
    at(1000);
    expect(store.add(input(6, 'c')).ok).toBe(true);
    expect(store.size()).toBe(1);
  });

  it('issues six-digit codes with leading zeros allowed and never two live equal codes', () => {
    const { store } = make({ ttlMs: 1000, globalLive: 1000, ipLive: 1000 });
    const codes = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const r = store.add(input(i));
      if (!r.ok) throw new Error('add failed');
      expect(r.entry.code).toMatch(/^\d{6}$/);
      codes.add(r.entry.code);
    }
    expect(codes.size).toBe(500);
  });
});

describe('WindowLimiter', () => {
  it('counts hits, refuses over the limit with a wait time, and reopens with the clock', () => {
    let now = 0;
    const l = new WindowLimiter(2, 1000, () => now);
    expect(l.hit('k').ok).toBe(true);
    expect(l.hit('k').ok).toBe(true);
    expect(l.hit('k')).toEqual({ ok: false, retryAfterSec: 1 });
    expect(l.hit('other').ok).toBe(true);
    now = 999;
    expect(l.peek('k').ok).toBe(false);
    now = 1000;
    expect(l.hit('k').ok).toBe(true);
  });

  it('record counts without checking; peek never counts; the key space is capped', () => {
    const l = new WindowLimiter(1, 1000, () => 0, 3);
    expect(l.peek('a').ok).toBe(true);
    expect(l.peek('a').ok).toBe(true);
    l.record('a');
    l.record('a');
    expect(l.peek('a').ok).toBe(false);
    ['b', 'c', 'd'].forEach((k) => l.record(k)); // evicts the oldest key ('a')
    expect(l.peek('a').ok).toBe(true);
  });

  it('refund takes back only an event of the window it was recorded in', () => {
    let now = 0;
    const l = new WindowLimiter(2, 1000, () => now);
    const first = l.record('k');
    l.refund('k', first);
    expect(l.peek('k').ok).toBe(true);
    // The window rolls between record and refund: the new window's events must stay counted.
    const old = l.record('k');
    now = 1000;
    l.record('k');
    l.record('k');
    l.refund('k', old);
    expect(l.peek('k').ok).toBe(false);
  });
});
