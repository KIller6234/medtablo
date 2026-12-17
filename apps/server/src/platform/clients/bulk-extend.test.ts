// ДП-8: bulk extension of the access of a group of clients (owner only, partial success).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateEntitlements } from '../entitlements/index.js';
import { addMonths, kyivDay } from './dates.js';
import { errCode, PLATFORM_ORIGIN } from '../test-kit.js';
import { makeClientsKit, type ClientsKit } from './test-support.js';

vi.mock('../entitlements/index.js', async (original) => ({
  ...(await original<typeof import('../entitlements/index.js')>()),
  invalidateEntitlements: vi.fn(),
}));

let kit: ClientsKit;
beforeAll(async () => {
  kit = await makeClientsKit('pbulk', {
    platform: { bulkRateLimit: { max: 10_000, timeWindowMs: 60_000 } },
  });
}, 600_000);
afterAll(async () => {
  await kit.close();
});
beforeEach(async () => {
  vi.mocked(invalidateEntitlements).mockClear();
  await kit.stepUp('owner'); // ADR 0038: the bulk change needs a fresh authenticator code
});

interface Result {
  clientId: string;
  status: 'ok' | 'skipped';
  endsOn?: string;
  code?: string;
}

const grantBody = (over: object = {}) => ({
  productCode: 'medical',
  planId: null,
  kind: 'subscription',
  status: 'active',
  startsOn: '2026-12-08',
  endsOn: '2027-01-31',
  limits: { screens: 3, branches: 1, users: 5 },
  options: [],
  branchIds: [],
  priceKop: 0,
  discountPct: 0,
  note: '',
  reason: 'signed',
  ...over,
});
async function granted(over: object = {}) {
  const id = await kit.client();
  const res = await kit.as('owner')('POST', `/clients/${id}/entitlements`, grantBody(over));
  if (res.statusCode !== 201) throw new Error(res.body);
  return { id, eid: res.json().id as string };
}
const bulk = (clientIds: string[], over: object = {}, who: 'owner' | 'manager' | null = 'owner') =>
  kit.as(who)('POST', '/entitlements/bulk-extend', {
    requestId: randomUUID(),
    clientIds,
    productCode: 'medical',
    months: 1,
    reason: 'paid by group invoice',
    ...over,
  });
const row = (eid: string) => kit.k.db.entitlement.findUniqueOrThrow({ where: { id: eid } });
const log = (organizationId: string, action = 'entitlement.extend') =>
  kit.k.db.auditLog.findMany({ where: { organizationId, actorType: 'platform', action } });

describe('bulk extension', () => {
  it('extends every client in its own transaction, journals each and the whole', async () => {
    const a = await granted();
    const b = await granted({ endsOn: '2027-03-31' });
    const requestId = randomUUID();
    const res = await bulk([a.id, b.id], { requestId });
    expect(res.statusCode).toBe(200);
    const out = res.json() as { total: number; ok: number; skipped: number; results: Result[] };
    expect([out.total, out.ok, out.skipped]).toEqual([2, 2, 0]);
    expect(out.results).toEqual([
      { clientId: a.id, status: 'ok', endsOn: '2027-02-28' },
      { clientId: b.id, status: 'ok', endsOn: '2027-04-30' },
    ]);
    expect((await row(a.eid)).endsAt).toEqual(new Date('2027-02-28T21:59:59.999Z'));
    expect(invalidateEntitlements).toHaveBeenCalledWith(a.id);
    expect(invalidateEntitlements).toHaveBeenCalledWith(b.id);
    const [entry] = await log(a.id);
    expect(entry).toMatchObject({
      entityId: a.eid,
      reason: 'paid by group invoice',
      before: { status: 'active', endsOn: '2027-01-31' },
      after: { status: 'active', endsOn: '2027-02-28', bulkId: requestId },
    });
    const summary = await kit.k.db.auditLog.findMany({
      where: { action: 'entitlement.bulk_extend', entityId: requestId },
    });
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      actorType: 'platform',
      organizationId: null,
      reason: 'paid by group invoice',
      after: { requested: 2, ok: 2, skipped: 0, months: 1 },
    });
    await kit.k.db.auditLog.count(); // the journal stays readable
  });

  it('partial success: skips with a reason, extends the rest', async () => {
    const good = await granted();
    const closed = await granted();
    await kit.k.db.entitlement.update({ where: { id: closed.eid }, data: { status: 'closed' } });
    const forever = await granted({ kind: 'no_subscription', endsOn: null });
    const none = await kit.client();
    const missing = 'no-such-client';
    vi.mocked(invalidateEntitlements).mockClear();
    const res = await bulk([good.id, closed.id, forever.id, none, missing]);
    expect(res.statusCode).toBe(200);
    const out = res.json() as { ok: number; skipped: number; results: Result[] };
    expect([out.ok, out.skipped]).toEqual([1, 4]);
    expect(out.results.map((r) => [r.status, r.code ?? 'ok'])).toEqual([
      ['ok', 'ok'],
      ['skipped', 'entitlement_closed_final'],
      ['skipped', 'no_term'],
      ['skipped', 'no_access'],
      ['skipped', 'not_found'],
    ]);
    expect((await row(closed.eid)).status).toBe('closed');
    expect(await log(closed.id)).toHaveLength(0);
    expect(invalidateEntitlements).toHaveBeenCalledTimes(1);
  });

  it('a deleted client is "not found", and so is the client of nobody else', async () => {
    const gone = await granted();
    await kit.k.db.organization.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    const res = await bulk([gone.id]);
    expect((res.json() as { results: Result[] }).results[0]).toMatchObject({
      status: 'skipped',
      code: 'not_found',
    });
    expect((await row(gone.eid)).endsAt).toEqual(new Date('2027-01-31T21:59:59.999Z'));
  });

  it('removes duplicate ids: a client is extended once', async () => {
    const a = await granted();
    const res = await bulk([a.id, a.id, a.id]);
    expect((res.json() as { total: number }).total).toBe(1);
    expect(await log(a.id)).toHaveLength(1);
    expect((await row(a.eid)).endsAt).toEqual(new Date('2027-02-28T21:59:59.999Z'));
  });

  it('a repeat of the same request does not extend again (idempotent)', async () => {
    const a = await granted();
    const requestId = randomUUID();
    await bulk([a.id], { requestId });
    const again = await bulk([a.id], { requestId });
    expect((again.json() as { results: Result[] }).results[0]).toMatchObject({
      status: 'skipped',
      code: 'already_done',
    });
    expect(await log(a.id)).toHaveLength(1);
    expect((await row(a.eid)).endsAt).toEqual(new Date('2027-02-28T21:59:59.999Z'));
  });

  it('a date: extends to it, skips a client whose end is later, becomes active', async () => {
    const early = await granted();
    const late = await granted({ endsOn: '2028-06-30' });
    const lapsed = await granted();
    await kit.k.db.entitlement.update({
      where: { id: lapsed.eid },
      data: {
        status: 'suspended',
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2026-10-31T21:59:59.999Z'),
      },
    });
    const res = await bulk([early.id, late.id, lapsed.id], {
      months: undefined,
      until: '2027-06-15',
    });
    const out = (res.json() as { results: Result[] }).results;
    expect(out.map((r) => r.code ?? r.endsOn)).toEqual([
      '2027-06-15',
      'date_not_later',
      '2027-06-15',
    ]);
    expect(await row(lapsed.eid)).toMatchObject({ status: 'active' });
    expect((await row(late.eid)).endsAt).toEqual(new Date('2028-06-30T20:59:59.999Z'));
  });

  it('refuses a date in the past for the whole request', async () => {
    const a = await granted();
    const res = await bulk([a.id], { months: undefined, until: '2020-01-01' });
    expect([res.statusCode, errCode(res)]).toEqual([400, 'end_in_past']);
    expect(await log(a.id)).toHaveLength(0);
  });

  it('an access of another product is not touched', async () => {
    const a = await granted();
    const res = await bulk([a.id], { productCode: 'nope' });
    expect((res.json() as { results: Result[] }).results[0]?.code).toBe('no_access');
    expect((await row(a.eid)).endsAt).toEqual(new Date('2027-01-31T21:59:59.999Z'));
  });

  it('a write that fails midway leaves the other clients done and that one unchanged', async () => {
    const a = await granted();
    const b = await granted();
    await kit.k.db.$executeRawUnsafe(
      `CREATE FUNCTION pbulk_fail() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN IF NEW."organizationId" = '${b.id}' AND NEW."action" = 'entitlement.extend' THEN
         RAISE EXCEPTION 'no journal'; END IF; RETURN NEW; END $$`,
    );
    await kit.k.db.$executeRawUnsafe(
      'CREATE TRIGGER pbulk_fail BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION pbulk_fail()',
    );
    try {
      const res = await bulk([a.id, b.id]);
      expect(res.statusCode).toBe(500);
      expect((await row(a.eid)).endsAt).toEqual(new Date('2027-02-28T21:59:59.999Z'));
      expect((await row(b.eid)).endsAt).toEqual(new Date('2027-01-31T21:59:59.999Z'));
    } finally {
      await kit.k.db.$executeRawUnsafe('DROP TRIGGER pbulk_fail ON "AuditLog"');
      await kit.k.db.$executeRawUnsafe('DROP FUNCTION pbulk_fail()');
    }
  });
});

describe('bulk extension: trial and other statuses (R1.1)', () => {
  it('skips a trial by default with the reason, extends past_due and suspended', async () => {
    const trial = await granted({ status: 'trial' });
    const late = await granted();
    await kit.k.db.entitlement.update({ where: { id: late.eid }, data: { status: 'past_due' } });
    const held = await granted();
    await kit.k.db.entitlement.update({ where: { id: held.eid }, data: { status: 'suspended' } });
    vi.mocked(invalidateEntitlements).mockClear();
    const res = await bulk([trial.id, late.id, held.id]);
    expect(res.statusCode).toBe(200);
    const out = res.json() as { ok: number; skipped: number; results: Result[] };
    expect([out.ok, out.skipped]).toEqual([2, 1]);
    expect(out.results.map((r) => [r.status, r.code ?? 'ok'])).toEqual([
      ['skipped', 'trial_skipped'],
      ['ok', 'ok'],
      ['ok', 'ok'],
    ]);
    expect((await row(trial.eid)).status).toBe('trial');
    expect((await row(trial.eid)).endsAt).toEqual(new Date('2027-01-31T21:59:59.999Z'));
    expect((await row(late.eid)).status).toBe('active');
    expect((await row(held.eid)).status).toBe('active');
    expect(await log(trial.id)).toHaveLength(0);
    expect(invalidateEntitlements).toHaveBeenCalledTimes(2);
  });

  it('includeTrial=true extends the trial too and keeps it a trial', async () => {
    const trial = await granted({ status: 'trial' });
    const res = await bulk([trial.id], { includeTrial: true });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { results: Result[] }).results[0]).toMatchObject({ status: 'ok' });
    // Extending a trial is not making it paid: the status stays, only the end moves.
    expect((await row(trial.eid)).status).toBe('trial');
    expect((await row(trial.eid)).endsAt).toEqual(new Date('2027-02-28T21:59:59.999Z'));
    const entry = await kit.k.db.auditLog.findFirstOrThrow({
      where: { organizationId: trial.id, action: 'entitlement.extend' },
    });
    expect(entry.before).toMatchObject({ status: 'trial' });
    expect(entry.after).toMatchObject({ status: 'trial' });
  });

  it('includeTrial=false is the same as the default; a closed access is skipped either way', async () => {
    const trial = await granted({ status: 'trial' });
    const closed = await granted();
    await kit.k.db.entitlement.update({ where: { id: closed.eid }, data: { status: 'closed' } });
    const res = await bulk([trial.id, closed.id], { includeTrial: true });
    const out = res.json() as { results: Result[] };
    expect(out.results.map((r) => r.code ?? 'ok')).toEqual(['ok', 'entitlement_closed_final']);
    const off = await granted({ status: 'trial' });
    const second = await bulk([off.id], { includeTrial: false });
    expect((second.json() as { results: Result[] }).results[0]?.code).toBe('trial_skipped');
  });

  it('refuses a non-boolean includeTrial and unknown fields (strict)', async () => {
    const a = await granted({ status: 'trial' });
    expect((await bulk([a.id], { includeTrial: 'yes' })).statusCode).toBe(400);
    expect((await bulk([a.id], { includeTrial: 1 })).statusCode).toBe(400);
    expect((await bulk([a.id], { includeTrails: true })).statusCode).toBe(400);
    expect((await row(a.eid)).status).toBe('trial');
  });

  it('a manager cannot send includeTrial either', async () => {
    const a = await granted({ status: 'trial' });
    const res = await bulk([a.id], { includeTrial: true }, 'manager');
    expect(res.statusCode).toBe(403);
    expect((await row(a.eid)).status).toBe('trial');
  });

  it('the summary row counts the skipped trial and records the flag', async () => {
    const trial = await granted({ status: 'trial' });
    const requestId = randomUUID();
    await bulk([trial.id], { requestId });
    const summary = await kit.k.db.auditLog.findFirstOrThrow({
      where: { action: 'entitlement.bulk_extend', entityId: requestId },
    });
    expect(summary.after).toMatchObject({
      includeTrial: false,
      skipped: 1,
      skippedClients: [{ clientId: trial.id, code: 'trial_skipped' }],
    });
  });
});

describe('bulk extension: notifications, repeats, races', () => {
  it('tells the boards about every extended client and about no skipped one', async () => {
    const good = await granted();
    const closed = await granted();
    await kit.k.db.entitlement.update({ where: { id: closed.eid }, data: { status: 'closed' } });
    const touch = vi.spyOn(kit.k.app.changes, 'touch');
    try {
      await bulk([good.id, closed.id, 'ghost']);
      expect(touch.mock.calls.map(([id]) => id)).toEqual([good.id]);
    } finally {
      touch.mockRestore();
    }
  });

  it('a failing notification does not break the loop or the answer', async () => {
    const a = await granted();
    const b = await granted();
    const touch = vi.spyOn(kit.k.app.changes, 'touch').mockImplementation(() => {
      throw new Error('boom');
    });
    try {
      const res = await bulk([a.id, b.id]);
      expect(res.statusCode).toBe(200);
      expect((res.json() as { ok: number }).ok).toBe(2);
    } finally {
      touch.mockRestore();
    }
  });

  it('repeating a request after a 500 extends the failed client, the other one is already done', async () => {
    const a = await granted();
    const b = await granted();
    const requestId = randomUUID();
    await kit.k.db.$executeRawUnsafe(
      `CREATE FUNCTION pbulk_fail2() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN IF NEW."organizationId" = '${b.id}' AND NEW."action" = 'entitlement.extend' THEN
         RAISE EXCEPTION 'no journal'; END IF; RETURN NEW; END $$`,
    );
    await kit.k.db.$executeRawUnsafe(
      'CREATE TRIGGER pbulk_fail2 BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION pbulk_fail2()',
    );
    try {
      expect((await bulk([a.id, b.id], { requestId })).statusCode).toBe(500);
    } finally {
      await kit.k.db.$executeRawUnsafe('DROP TRIGGER pbulk_fail2 ON "AuditLog"');
      await kit.k.db.$executeRawUnsafe('DROP FUNCTION pbulk_fail2()');
    }
    // The broken request left a summary that says so.
    const [broken] = await kit.k.db.auditLog.findMany({
      where: { action: 'entitlement.bulk_extend', entityId: requestId },
    });
    expect(broken?.after).toMatchObject({ aborted: true, processed: 1, ok: 1 });
    const again = await bulk([a.id, b.id], { requestId });
    expect((again.json() as { results: Result[] }).results.map((r) => r.code ?? r.status)).toEqual([
      'already_done',
      'ok',
    ]);
    expect((await row(a.eid)).endsAt).toEqual(new Date('2027-02-28T21:59:59.999Z'));
    expect((await row(b.eid)).endsAt).toEqual(new Date('2027-02-28T21:59:59.999Z'));
    expect(await log(a.id)).toHaveLength(1);
    expect(await log(b.id)).toHaveLength(1);
  });

  it('a repeat that finds everything done writes no second summary', async () => {
    const a = await granted();
    const requestId = randomUUID();
    await bulk([a.id], { requestId });
    await bulk([a.id], { requestId });
    const summaries = await kit.k.db.auditLog.count({
      where: { action: 'entitlement.bulk_extend', entityId: requestId },
    });
    expect(summaries).toBe(1);
  });

  it('equal requests at once: exactly one extends, the date moves once, one journal row', async () => {
    for (let round = 0; round < 25; round++) {
      const a = await granted();
      const requestId = randomUUID();
      const n = 3 + (round % 3);
      const all = await Promise.all(Array.from({ length: n }, () => bulk([a.id], { requestId })));
      const codes = all.map((r) => (r.json() as { results: Result[] }).results[0]!);
      expect(codes.filter((r) => r.status === 'ok')).toHaveLength(1);
      for (const other of codes.filter((r) => r.status === 'skipped')) {
        expect(['write_conflict', 'already_done']).toContain(other.code);
      }
      expect(await log(a.id)).toHaveLength(1);
      expect((await row(a.eid)).endsAt).toEqual(new Date('2027-02-28T21:59:59.999Z'));
    }
  });

  it('months of an expired access count from today and make it active', async () => {
    const lapsed = await granted();
    await kit.k.db.entitlement.update({
      where: { id: lapsed.eid },
      data: {
        status: 'past_due',
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2026-10-31T21:59:59.999Z'),
      },
    });
    const res = await bulk([lapsed.id], { months: 3 });
    const expected = addMonths(kyivDay(kit.k.now()), 3);
    expect((res.json() as { results: Result[] }).results[0]).toMatchObject({
      status: 'ok',
      endsOn: expected,
    });
    expect((await row(lapsed.eid)).status).toBe('active');
  });
});

describe('bulk extension: refusals', () => {
  it('only the owner; a manager and anonymous get nothing, nothing changes', async () => {
    const a = await granted();
    const asManager = await bulk([a.id], {}, 'manager');
    expect([asManager.statusCode, errCode(asManager)]).toEqual([403, 'forbidden']);
    expect((await bulk([a.id], {}, null)).statusCode).toBe(401);
    expect((await row(a.eid)).endsAt).toEqual(new Date('2027-01-31T21:59:59.999Z'));
  });

  it('refuses a foreign Origin (CSRF)', async () => {
    const a = await granted();
    const cookie = await kit.k.session(await kit.k.user('owner2', 'owner'));
    const res = await kit.k.app.inject({
      method: 'POST',
      url: '/api/platform/entitlements/bulk-extend',
      headers: { origin: 'https://evil.example', cookie },
      payload: {
        requestId: randomUUID(),
        clientIds: [a.id],
        productCode: 'medical',
        months: 1,
        reason: 'x',
      },
    });
    expect(res.statusCode).toBe(403);
    expect((await row(a.eid)).endsAt).toEqual(new Date('2027-01-31T21:59:59.999Z'));
  });

  it.each<[string, object]>([
    ['no reason', { reason: undefined }],
    ['blank reason', { reason: '   ' }],
    ['empty list', { clientIds: [] }],
    ['201 ids', { clientIds: Array.from({ length: 201 }, (_, i) => `c${i}`) }],
    ['no period', { months: undefined }],
    ['period and date', { until: '2030-01-01' }],
    ['two months', { months: 2 }],
    ['wrong date', { months: undefined, until: '2027-04-31' }],
    ['no request id', { requestId: undefined }],
    ['bad request id', { requestId: 'one' }],
    ['id with a bad character', { clientIds: ['a b'] }],
    ['unknown key', { organizationId: 'x' }],
  ])('400: %s', async (_name, over) => {
    const a = await granted();
    vi.mocked(invalidateEntitlements).mockClear();
    const ids = 'clientIds' in over ? (over as { clientIds: string[] }).clientIds : [a.id];
    const res = await bulk(ids, over);
    expect(res.statusCode).toBe(400);
    expect((await row(a.eid)).endsAt).toEqual(new Date('2027-01-31T21:59:59.999Z'));
    expect(invalidateEntitlements).not.toHaveBeenCalled();
  });

  it('exactly 200 ids is allowed', async () => {
    const res = await bulk(Array.from({ length: 200 }, (_, i) => `ghost-${i}`));
    expect(res.statusCode).toBe(200);
    expect((res.json() as { skipped: number }).skipped).toBe(200);
  }, 60_000);
});

describe('bulk extension: rate limit', () => {
  const payload = () => ({
    requestId: randomUUID(),
    clientIds: ['ghost'],
    productCode: 'medical',
    months: 1,
    reason: 'rate',
  });
  const limitedKit = () =>
    makeClientsKit('pbulkrate', {
      platform: { bulkRateLimit: { max: 2, timeWindowMs: 60_000 } },
    });

  it('answers 429 after the limit of the route', async () => {
    const limited = await limitedKit();
    try {
      await limited.stepUp('owner');
      const statuses: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        statuses.push(
          (await limited.as('owner')('POST', '/entitlements/bulk-extend', payload())).statusCode,
        );
      }
      expect(statuses).toEqual([200, 200, 429]);
    } finally {
      await limited.close();
    }
  });

  it.each(['anonymous', 'manager'] as const)(
    'counts the refused calls of %s too: 20 calls end in 429',
    async (who) => {
      const limited = await limitedKit();
      try {
        const statuses: number[] = [];
        for (let i = 0; i < 20; i += 1) {
          const res = await limited.as(who === 'manager' ? 'manager' : null)(
            'POST',
            '/entitlements/bulk-extend',
            payload(),
          );
          statuses.push(res.statusCode);
        }
        const refused = who === 'manager' ? 403 : 401;
        expect(statuses.slice(0, 2)).toEqual([refused, refused]);
        expect(statuses.slice(2).every((c) => c === 429)).toBe(true);
      } finally {
        await limited.close();
      }
    },
  );

  it('limits the owner by user as well, whatever the address', async () => {
    const limited = await limitedKit();
    try {
      const user = await limited.k.user('owner3', 'owner');
      const cookie = await limited.k.session(user);
      await limited.k.stepUp(user, cookie);
      const statuses: number[] = [];
      for (let i = 0; i < 4; i += 1) {
        const res = await limited.k.app.inject({
          method: 'POST',
          url: '/api/platform/entitlements/bulk-extend',
          headers: { origin: PLATFORM_ORIGIN, cookie },
          remoteAddress: `203.0.113.${10 + i}`,
          payload: payload(),
        });
        statuses.push(res.statusCode);
      }
      expect(statuses).toEqual([200, 200, 429, 429]);
    } finally {
      await limited.close();
    }
  });
});
