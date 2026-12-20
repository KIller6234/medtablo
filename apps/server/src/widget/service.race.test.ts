// A revoke that lands while the key is being read must not leave the old row in the cache.
import { describe, expect, it } from 'vitest';
import { createWidgetService, type WidgetServiceDeps } from './service.js';

const KEY = `wk_${'k'.repeat(22)}`;

describe('widget key cache', () => {
  it('does not cache a row read before a revoke', async () => {
    const pending: ((row: unknown) => void)[] = [];
    const db = { widgetKey: { findFirst: () => new Promise((done) => pending.push(done)) } };
    const service = createWidgetService({ db, clock: () => 0 } as unknown as WidgetServiceDeps);
    const slow = service.lookup(KEY);
    service.forget(KEY);
    pending[0]!({ id: 'k1', publicKey: KEY });
    await slow;
    const after = service.lookup(KEY);
    expect(pending).toHaveLength(2);
    pending[1]!(null);
    expect(await after).toBeNull();
  });
});
