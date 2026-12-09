// ДП-7: the poller never calls the queue system of a clinic whose access has no queue option (or is
// closed); a clinic without any access record is polled as before.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { makeClock, makeKit, type Kit } from '../screens/test-kit.js';
import type { QueueFetcher, QueueFetchRequest } from './fetcher.js';
import { DEV_POLICY } from './ssrf.js';

const clock = makeClock();
let k: Kit;
let seen: QueueFetchRequest[];
const fetcher: QueueFetcher = (r) => {
  seen.push(r);
  return Promise.resolve({ kind: 'ok', json: [], httpStatus: 200 });
};
const org = () => k.ids.org;

async function access(options: string[] | null, status: 'active' | 'suspended' | 'closed') {
  await k.db.entitlement.deleteMany({ where: { organizationId: org() } });
  if (options)
    await k.db.entitlement.create({
      data: {
        organizationId: org(),
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: 5 },
        options,
        startsAt: new Date(clock.now() - 86_400_000),
        endsAt: new Date(clock.now() + 86_400_000),
        status,
        createdBy: 'system',
      },
    });
  invalidateEntitlements(org());
}

beforeAll(async () => {
  k = await makeKit({
    prefix: 'qopt',
    clock,
    app: { queue: { fetcher, now: clock.now, policy: DEV_POLICY, maxPerMinute: 1000 } },
  });
}, 600_000);
beforeEach(async () => {
  seen = [];
  await k.reset();
  await k.db.settings.deleteMany({ where: { organizationId: org() } });
  await k.db.settings.create({
    data: {
      organizationId: org(),
      langRotation: { langs: ['uk'], seconds: 15 },
      alerts: { oblast: 10, regionId: null, partialAsYellow: true, siren: false },
      queue: {
        enabled: true,
        url: 'http://127.0.0.1:9/q',
        intervalSec: 10,
        listField: '',
        ticketField: 'ticket',
        cabinetField: 'cabinet',
      },
    },
  });
});
afterAll(async () => {
  await k.db.entitlement.deleteMany({ where: { organizationId: org() } });
  await k.db.settings.deleteMany({ where: { organizationId: org() } });
  await k.close();
});

const poll = async () => {
  await k.app.queue.loadAll();
  clock.advance(60_000);
  await k.app.queue.tick();
  await k.app.queue.idle();
};

describe('the poller and the queue option', () => {
  it('fail-open: an access that cannot be read does not stop the polling', async () => {
    await access(['queue'], 'active');
    const spy = vi.spyOn(k.db.entitlement, 'findMany').mockRejectedValue(new Error('db down'));
    try {
      invalidateEntitlements(org());
      await poll();
    } finally {
      spy.mockRestore();
    }
    expect(seen.length).toBeGreaterThan(0);
  });

  it('polls with the option', async () => {
    await access(['queue'], 'active');
    await poll();
    expect(seen.length).toBeGreaterThan(0);
    expect(k.app.queue.statusFor(org()).status).not.toBe('off');
  });

  it('polls a suspended access that keeps the option', async () => {
    await access(['queue'], 'suspended');
    await poll();
    expect(seen.length).toBeGreaterThan(0);
  });

  it.each([
    ['without the option', [], 'active'],
    ['closed', ['queue'], 'closed'],
  ] as const)('does not call the external API: %s', async (_name, options, status) => {
    await access([...options], status);
    await poll();
    expect(seen).toEqual([]);
    expect(k.app.queue.statusFor(org()).status).toBe('off');
  });

  it('no access record: polled as before', async () => {
    await access(null, 'active');
    await poll();
    expect(seen.length).toBeGreaterThan(0);
  });

  it('stops polling and clears the block when the option is switched off', async () => {
    await access(['queue'], 'active');
    await poll();
    expect(k.app.queue.statusFor(org()).status).not.toBe('off');
    const before = seen.length;
    await access([], 'active');
    await poll();
    expect(k.app.queue.statusFor(org()).status).toBe('off');
    expect(seen.length).toBe(before);
  });
});
