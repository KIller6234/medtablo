import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { errCode, makeKit, type Kit } from '../screens/test-kit.js';

const publish = vi.fn<(organizationId: string, version: number) => void>();
/** Organizations published since the last clear (the debounce is bypassed with flush()). */
const published = (kit: Kit = k) => {
  kit.app.changes.publisher.flush();
  return publish.mock.calls.map((c) => c[0]).filter((id) => id === kit.ids.org);
};
/** The seam of the rotation PUT: set per test; receives the attempt number (1, 2, ...). */
let onRead: ((attempt: number) => Promise<void>) | null = null;
const seen: number[] = [];
const seam = async (attempt: number) => {
  seen.push(attempt);
  await onRead?.(attempt);
};
/** Attempts 1 and 2 ran in order. Other test files share the database and may abort a later attempt too. */
const expectRetried = () => {
  expect(seen.length).toBeGreaterThanOrEqual(2);
  expect(seen.slice(0, 2)).toEqual([1, 2]);
};
const conflict = () => Object.assign(new Error('could not serialize'), { code: '40001' });

let k: Kit;
/** Same app with SERIALIZABLE switched off: pins the row-count check without the isolation. */
let weak: Kit;
beforeAll(async () => {
  k = await makeKit({
    prefix: 'lrace',
    app: { realtime: { publish }, settings: { afterRead: seam } },
  });
  weak = await makeKit({
    prefix: 'lraceweak',
    app: {
      realtime: { publish },
      settings: { afterRead: seam, isolationLevel: 'ReadCommitted' },
    },
  });
}, 600_000);
const kits = () => [k, weak];
const wipe = async () => {
  for (const kit of kits()) {
    const orgs = { organizationId: { in: [kit.ids.org, kit.ids.other] } };
    await kit.db.settings.deleteMany({ where: orgs });
    await kit.db.language.deleteMany({ where: orgs });
  }
};
beforeEach(async () => {
  // A publish still pending from the previous test must not land in this one.
  for (const kit of kits()) kit.app.changes.publisher.flush();
  await wipe();
  await k.reset();
  await weak.reset();
  publish.mockClear();
  onRead = null;
  seen.length = 0;
});
afterAll(async () => {
  await wipe();
  await k.close();
  await weak.close();
});

const URL = '/api/settings/lang-rotation';
const lang = (kit: Kit, code: string, extra: Record<string, unknown> = {}) =>
  kit.db.language.create({
    data: { organizationId: kit.ids.org, code, name: `N-${code}`, ...extra },
  });
const auditRows = (kit: Kit) =>
  kit.db.auditLog.findMany({ where: { organizationId: kit.ids.org, entity: 'lang-rotation' } });
const rotationOf = async (kit: Kit) =>
  JSON.stringify(
    (await kit.db.settings.findUnique({ where: { organizationId: kit.ids.org } }))?.langRotation ??
      {},
  );

/**
 * Interleaving: the PUT reads `de` (disabled) and waits at the seam (attempt 1 only); the language
 * is deleted and committed by a second request; then the PUT continues.
 */
async function putWhileDeleting(kit: Kit) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let reached!: () => void;
  const atSeam = new Promise<void>((r) => (reached = r));
  onRead = async (attempt) => {
    if (attempt !== 1) return;
    reached();
    await gate;
  };
  const put = kit.call('PUT', URL, 'admin', { langs: ['uk', 'de'], seconds: 20 });
  await atSeam;
  expect((await kit.call('DELETE', '/api/languages/de', 'admin')).statusCode).toBe(204);
  kit.app.changes.publisher.flush();
  publish.mockClear(); // the DELETE's own notification is not under test
  release();
  return put;
}

describe('PUT /api/settings/lang-rotation vs a concurrent DELETE of the language', () => {
  it('SERIALIZABLE alone: the write aborts (40001), the retry sees no `de` and answers 400', async () => {
    await lang(k, 'de', { enabled: false });
    const res = await putWhileDeleting(k);
    // Two attempts prove the abort path ran (the count check would have ended it after one).
    expectRetried();
    expect(res.statusCode).toBe(400);
    expect(errCode(res)).toBe('language_unavailable');
    expect(await auditRows(k)).toEqual([]);
    expect(await rotationOf(k)).not.toContain('de');
    // A rolled-back write may still notify (over-notification is harmless: the board refetches
    // and gets a 304), but the stored data above is unchanged.
  });

  it('the row-count check alone (isolation weakened): 409 write_conflict, no false audit row', async () => {
    await lang(weak, 'de', { enabled: false });
    const res = await putWhileDeleting(weak);
    expect(seen).toEqual([1]); // not an isolation abort: nothing to retry
    expect(res.statusCode).toBe(409);
    expect(errCode(res)).toBe('write_conflict');
    expect(await auditRows(weak)).toEqual([]);
    expect(await rotationOf(weak)).not.toContain('de');
  });
});

describe('retry on a serialization failure', () => {
  it('one 40001 on the first attempt: the retry succeeds, one audit row, one notification', async () => {
    await lang(k, 'en');
    onRead = async (attempt) => {
      if (attempt === 1) throw conflict();
    };
    const res = await k.call('PUT', URL, 'admin', { langs: ['uk', 'en'], seconds: 25 });
    expect(res.statusCode, res.body).toBe(200);
    expectRetried();
    expect(await auditRows(k)).toHaveLength(1);
    expect(published()).toEqual([k.ids.org]);
    expect(await rotationOf(k)).toContain('25');
  });

  it('a conflict on every attempt: 409 write_conflict after 3 attempts, nothing written or notified', async () => {
    await lang(k, 'en');
    onRead = async () => {
      throw conflict();
    };
    const res = await k.call('PUT', URL, 'admin', { langs: ['uk', 'en'], seconds: 25 });
    expect(res.statusCode).toBe(409);
    expect(errCode(res)).toBe('write_conflict');
    expect(seen).toEqual([1, 2, 3]);
    expect(await auditRows(k)).toEqual([]);
    expect(published()).toEqual([]); // the conflicts happen before any write
  });

  it('other errors are not retried', async () => {
    await lang(k, 'en');
    onRead = async () => {
      throw new Error('boom');
    };
    const res = await k.call('PUT', URL, 'admin', { langs: ['uk', 'en'], seconds: 25 });
    expect(res.statusCode).toBe(500);
    expect(seen).toEqual([1]);
  });
});

describe('realtime publish', () => {
  it('rotation: called once with the organization id after a change, not for a no-op or a refusal', async () => {
    await lang(k, 'en');
    const body = { langs: ['uk', 'en'], seconds: 25 };
    expect((await k.call('PUT', URL, 'admin', body)).statusCode).toBe(200);
    expect(published()).toEqual([k.ids.org]);
    expect((await k.call('PUT', URL, 'admin', body)).statusCode).toBe(200); // same values
    expect(
      (await k.call('PUT', URL, 'admin', { langs: ['uk', 'zz'], seconds: 25 })).statusCode,
    ).toBe(400);
    expect((await k.call('PUT', URL, 'viewer', body)).statusCode).toBe(403);
    expect(published()).toEqual([k.ids.org]);
  });

  it('rotation: enabling a disabled language alone is a change', async () => {
    await lang(k, 'en');
    await k.call('PUT', URL, 'admin', { langs: ['uk', 'en'], seconds: 15 });
    publish.mockClear();
    await lang(k, 'de', { enabled: false });
    expect(
      (await k.call('PUT', URL, 'admin', { langs: ['uk', 'en', 'de'], seconds: 15 })).statusCode,
    ).toBe(200);
    expect(published()).toEqual([k.ids.org]);
  });

  it('appearance and organization profile notify only when something changed', async () => {
    const look = { theme: 'green', largeText: true };
    expect((await k.call('PUT', '/api/appearance', 'admin', look)).statusCode).toBe(200);
    expect((await k.call('PUT', '/api/appearance', 'admin', look)).statusCode).toBe(200);
    expect(published()).toEqual([k.ids.org]);
    publish.mockClear();
    const profile = { name: 'Нова назва', subtitle: '' };
    expect((await k.call('PUT', '/api/organization', 'admin', profile)).statusCode).toBe(200);
    expect((await k.call('PUT', '/api/organization', 'admin', profile)).statusCode).toBe(200);
    expect(published()).toEqual([k.ids.org]);
  });

  it('a throwing sink does not fail the write', async () => {
    publish.mockImplementationOnce(() => {
      throw new Error('hub down');
    });
    const r = await k.call('PUT', '/api/appearance', 'admin', { theme: 'green', largeText: false });
    expect(r.statusCode).toBe(200);
    expect(published()).toEqual([k.ids.org]); // the sink ran (and threw); the request was not affected
  });
});
