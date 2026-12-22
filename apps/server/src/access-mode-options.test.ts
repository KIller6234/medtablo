// Options of an access (ДП-7, ADR 0021): the queue API is off without the option and after a closed
// access; the poller does not call a clinic without the option; GET /api/access names the options.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeSupportKit, type SupportKit } from './auth/impersonation-kit.js';
import { OPTION_PREFIXES, OPTIONS_NOT_ENFORCED, optionOfRoute } from './access-mode-options.js';
import { invalidateEntitlements } from './platform/entitlements/index.js';
import { endOfKyivDay, kyivDay, startOfKyivDay } from './platform/clients/dates.js';
import { errCode } from './platform/test-kit.js';

type Status = 'active' | 'suspended' | 'closed';
const DAY = 86_400_000;
let s: SupportKit;

beforeAll(async () => {
  s = await makeSupportKit('amopt');
}, 600_000);
afterAll(async () => {
  await s.close();
});

async function clinicWith(options: string[] | 'none', status: Status = 'active') {
  const clinic = await s.clinic();
  if (options !== 'none') {
    await s.ck.k.db.entitlement.create({
      data: {
        organizationId: clinic.id,
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: 5 },
        options,
        startsAt: startOfKyivDay(kyivDay(Date.now() - 30 * DAY)),
        endsAt: endOfKyivDay(kyivDay(Date.now() + 10 * DAY)),
        status,
        createdBy: 'system',
      },
    });
    invalidateEntitlements(clinic.id);
  }
  return { id: clinic.id, cookie: await s.plainSession(clinic.owner.id, clinic.id) };
}

const QUEUE_ROUTES = [
  ['GET', '/api/settings/queue'],
  ['GET', '/api/settings/queue/status'],
  ['PUT', '/api/settings/queue'],
  ['POST', '/api/settings/queue/check'],
] as const;

describe('the queue option', () => {
  it('without the option every queue route answers 403 option_disabled, before the body', async () => {
    const { cookie } = await clinicWith(['widget']);
    for (const [method, url] of QUEUE_ROUTES) {
      const res = await s.ck.k.app.inject({
        method,
        url,
        payload: method === 'GET' ? undefined : '{"broken": ',
        headers: {
          'content-type': 'application/json',
          origin: 'https://admin.example.org',
          cookie,
        },
      });
      expect([method, url, res.statusCode, errCode(res)]).toEqual([
        method,
        url,
        403,
        'option_disabled',
      ]);
    }
  });

  it('with the option the routes work', async () => {
    const { cookie } = await clinicWith(['queue']);
    expect((await s.client(cookie, 'GET', '/api/settings/queue')).statusCode).toBe(200);
    expect((await s.client(cookie, 'GET', '/api/settings/queue/status')).statusCode).toBe(200);
  });

  it('a suspended access keeps its options (view only), a suspended one without it is refused', async () => {
    const withQueue = await clinicWith(['queue'], 'suspended');
    expect((await s.client(withQueue.cookie, 'GET', '/api/settings/queue')).statusCode).toBe(200);
    const without = await clinicWith([], 'suspended');
    const res = await s.client(without.cookie, 'GET', '/api/settings/queue');
    expect([res.statusCode, errCode(res)]).toEqual([403, 'option_disabled']);
  });

  it('a closed access has no options', async () => {
    const { cookie } = await clinicWith(['queue'], 'closed');
    const res = await s.client(cookie, 'GET', '/api/settings/queue');
    expect([res.statusCode, errCode(res)]).toEqual([403, 'option_disabled']);
  });

  it('no access record: not restricted, as before', async () => {
    const { cookie } = await clinicWith('none');
    expect((await s.client(cookie, 'GET', '/api/settings/queue')).statusCode).toBe(200);
  });

  it('the option of another organization changes nothing', async () => {
    await clinicWith(['queue']);
    const { cookie } = await clinicWith([]);
    expect(errCode(await s.client(cookie, 'GET', '/api/settings/queue'))).toBe('option_disabled');
  });

  it('every queue route of the route table is covered by the prefix table (default deny)', () => {
    const queueRoutes = s.ck.k.app.routeTable.filter((r) => r.url.includes('settings/queue'));
    expect(new Set(queueRoutes.map((r) => r.url)).size).toBe(3);
    expect(queueRoutes.filter((r) => optionOfRoute(r.url) !== 'queue')).toEqual([]);
    expect(optionOfRoute('/api/settings/queue/anything-new')).toBe('queue');
    expect(optionOfRoute('/api/settings/queues')).toBeNull();
    expect(optionOfRoute('/api/settings/alerts')).toBeNull();
    expect(Object.values(OPTION_PREFIXES)).toEqual(['queue', 'widget', 'api', 'branding']);
  });

  it('no option is left without a server switch', () => {
    expect([...OPTIONS_NOT_ENFORCED]).toEqual([]);
  });
});

describe('the branding option (P2.14, ADR 0045)', () => {
  const BRAND = '/api/organization/board-brand';
  const NEW_ROUTES = [
    ['GET', BRAND],
    ['PUT', BRAND],
    ['PUT', `${BRAND}/background`],
    ['DELETE', `${BRAND}/background`],
  ] as const;

  it('without the option every board-brand route answers 403 option_disabled', async () => {
    const { cookie } = await clinicWith(['queue']);
    for (const [method, url] of NEW_ROUTES) {
      const res = await s.ck.k.app.inject({
        method,
        url,
        headers: { origin: 'https://admin.example.org', cookie },
      });
      expect([method, url, res.statusCode, errCode(res)]).toEqual([
        method,
        url,
        403,
        'option_disabled',
      ]);
    }
  });

  it('with the option the routes work; the older own-brand routes never needed it', async () => {
    const withIt = await clinicWith(['branding']);
    expect((await s.client(withIt.cookie, 'GET', BRAND)).statusCode).toBe(200);
    const without = await clinicWith(['queue']);
    expect((await s.client(without.cookie, 'GET', '/api/organization/branding')).statusCode).toBe(
      200,
    );
    expect(
      (await s.client(without.cookie, 'GET', '/api/settings/organization/logo')).statusCode,
    ).toBe(200);
  });

  it('every board-brand route of the route table is covered by the prefix table', () => {
    const routes = s.ck.k.app.routeTable.filter((r) => r.url.startsWith(BRAND));
    expect(routes.length).toBeGreaterThanOrEqual(4);
    expect(routes.filter((r) => optionOfRoute(r.url) !== 'branding')).toEqual([]);
  });
});

describe('GET /api/access options', () => {
  const options = async (cookie: string) =>
    ((await s.client(cookie, 'GET', '/api/access')).json() as { options: string[] }).options;

  it('lists only the names of the switched-on options', async () => {
    expect(await options((await clinicWith(['queue', 'api'])).cookie)).toEqual(['queue', 'api']);
    expect(await options((await clinicWith([])).cookie)).toEqual([]);
  });

  it('closed: none; no access record: all (nothing is restricted)', async () => {
    expect(await options((await clinicWith(['queue'], 'closed')).cookie)).toEqual([]);
    expect(await options((await clinicWith('none')).cookie)).toEqual([
      'queue',
      'widget',
      'api',
      'branding',
    ]);
  });
});

describe('a change of the access renews the boards by itself (no manual touch)', () => {
  const version = (id: string) => s.ck.k.app.changes.versions.get(id);
  const as = () => s.ck.as('owner');

  it('status and extend bump the state version of the clinic', async () => {
    const clinic = await clinicWith(['queue']);
    const row = await s.ck.k.db.entitlement.findFirstOrThrow({
      where: { organizationId: clinic.id },
    });
    let before = version(clinic.id);
    const st = await as()('POST', `/clients/${clinic.id}/entitlements/${row.id}/status`, {
      status: 'suspended',
      reason: 'test',
    });
    expect(st.statusCode).toBe(200);
    expect(version(clinic.id)).toBeGreaterThan(before);
    before = version(clinic.id);
    const ext = await as()('POST', `/clients/${clinic.id}/entitlements/${row.id}/extend`, {
      months: 1,
      currentEndsAt: row.endsAt!.toISOString(),
      reason: 'test',
    });
    expect(ext.statusCode, ext.body).toBe(200);
    expect(version(clinic.id)).toBeGreaterThan(before);
  });

  it('grant bumps the state version of the clinic', async () => {
    const clinic = await clinicWith('none');
    const before = version(clinic.id);
    const res = await as()('POST', `/clients/${clinic.id}/entitlements`, {
      productCode: 'medical',
      planId: null,
      kind: 'no_subscription',
      status: 'active',
      startsOn: kyivDay(Date.now()),
      endsOn: null,
      limits: { screens: 3, branches: 1, users: 3 },
      options: ['queue'],
      branchIds: [],
      priceKop: 0,
      discountPct: 0,
      note: '',
      reason: 'test',
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(version(clinic.id)).toBeGreaterThan(before);
  });

  it('the daily job hook is the same notification (wiring pinned)', () => {
    const src = readFileSync(join(__dirname, 'app.ts'), 'utf8');
    expect(src).toMatch(/onChanged:\s*\(id\)\s*=>\s*\{?\s*void accessChanged\(app, id\)/);
  });
});
