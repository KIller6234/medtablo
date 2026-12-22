// СА-12 (ADR 0048): the cache of the settings: stale reads retry, a read that sees a change tells the
// consumers, an old read never overwrites a new one, a failed reload after a commit is not an error.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../db.js';
import { createSecretBox } from './secret-box.js';
import { createPlatformSettings } from './store.js';

type Row = { key: string; value: string; secret: boolean; updatedBy: string; updatedAt: Date };
const row = (key: string, value: string, secret = false, at = 1): Row => ({
  key,
  value,
  secret,
  updatedBy: 'o@x.org',
  updatedAt: new Date(at),
});

function fake() {
  const state = {
    rows: [] as Row[],
    fail: false,
    gate: null as null | Promise<void>,
    calls: 0,
  };
  const db = {
    platformSetting: {
      findMany: async () => {
        state.calls += 1;
        const snapshot = state.rows.map((r) => ({ ...r }));
        if (state.gate) await state.gate;
        if (state.fail) throw new Error('db down');
        return snapshot;
      },
    },
  } as unknown as PrismaClient;
  let t = 1_000_000;
  const warns: unknown[] = [];
  const store = createPlatformSettings({
    db,
    box: null,
    log: { warn: (o) => void warns.push(o) },
    now: () => t,
  });
  return { state, store, warns, advance: (ms: number) => void (t += ms) };
}

describe('settings cache', () => {
  it('a first read that failed is retried by the next use, at most every 30 seconds', async () => {
    const f = fake();
    f.state.fail = true;
    await expect(f.store.load()).rejects.toThrow();
    f.state.rows = [row('seller.name', 'ТОВ')];
    f.state.fail = false;
    f.advance(1_000);
    expect(f.store.peek('seller.name')).toBeUndefined();
    expect(f.state.calls).toBe(1);
    f.advance(30_000);
    f.store.peek('seller.name');
    await new Promise((r) => setTimeout(r, 10));
    expect(f.store.peek('seller.name')).toBe('ТОВ');
    expect(f.state.calls).toBe(2);
  });

  it('a read of the page that sees a different value tells the consumers; the same value does not', async () => {
    const f = fake();
    f.state.rows = [row('seller.name', 'A')];
    await f.store.load();
    let told = 0;
    f.store.onChange(() => void (told += 1));
    await f.store.refresh();
    expect(told).toBe(0);
    f.state.rows = [row('seller.name', 'B', false, 2)];
    await f.store.refresh();
    expect(told).toBe(1);
    expect(f.store.peek('seller.name')).toBe('B');
    await f.store.refresh();
    expect(told).toBe(1);
  });

  it('the first successful read after a failed start tells the consumers', async () => {
    const f = fake();
    f.state.fail = true;
    await f.store.load().catch(() => undefined);
    let told = 0;
    f.store.onChange(() => void (told += 1));
    f.state.fail = false;
    f.state.rows = [row('seller.name', 'A')];
    await f.store.refresh();
    expect(told).toBe(1);
  });

  it('an older read that finishes late does not overwrite a newer one', async () => {
    const f = fake();
    f.state.rows = [row('seller.name', 'old')];
    let release!: () => void;
    f.state.gate = new Promise<void>((r) => (release = r));
    const slow = f.store.load();
    await new Promise((r) => setTimeout(r, 5));
    f.state.gate = null;
    f.state.rows = [row('seller.name', 'new', false, 2)];
    await f.store.changed();
    expect(f.store.peek('seller.name')).toBe('new');
    release();
    await slow;
    expect(f.store.peek('seller.name')).toBe('new');
  });

  it('changed() does not throw when the reload fails, and the cache is retried later', async () => {
    const f = fake();
    f.state.rows = [row('seller.name', 'A')];
    await f.store.load();
    f.state.rows = [row('seller.name', 'B', false, 2)];
    f.state.fail = true;
    await expect(f.store.changed()).resolves.toBeUndefined();
    expect(f.warns).toHaveLength(1);
    expect(JSON.stringify(f.warns)).not.toContain('B');
    expect(f.store.peek('seller.name')).toBe('A');
    f.state.fail = false;
    f.advance(31_000);
    f.store.peek('seller.name');
    await new Promise((r) => setTimeout(r, 10));
    expect(f.store.peek('seller.name')).toBe('B');
  });

  it('decides what is a secret by the registry, not by the column of the row', async () => {
    const key = randomBytes(32);
    const box = createSecretBox({ current: key });
    const f = fake();
    const store = createPlatformSettings({
      db: {
        platformSetting: {
          findMany: async () => [
            // A row that claims to be open, but the registry says secret: it must open as one.
            row('alerts.token', box.encrypt('alerts.token', 'registry-token-0123456789'), false),
            // A row that claims to be secret for an open key: its text is shown as text.
            row('seller.name', 'ТОВ', true),
          ],
        },
      } as unknown as PrismaClient,
      box,
      log: { warn: () => undefined },
    });
    await store.load();
    expect(store.peek('alerts.token')).toBe('registry-token-0123456789');
    expect(store.rows().get('alerts.token')?.secret).toBe(true);
    expect(store.rows().get('seller.name')?.secret).toBe(false);
    void f;
  });
});
