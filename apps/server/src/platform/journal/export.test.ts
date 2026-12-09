// СА-13: CSV export of the platform journal.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../../tests/support/purge-platform-audit.js';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';
import { PLATFORM_ORIGIN, type TestUser } from '../test-kit.js';
import { writePlatformAudit } from '../audit.js';
import { prepareExport } from './export.js';

const TAG = `jx-${randomUUID().slice(0, 8)}`;
const STAFF = `${TAG}-staff@platform.test`;
let c: ClientsKit;
let org: string;
let other: string;

beforeAll(async () => {
  c = await makeClientsKit('pjexport');
  org = await c.client({ name: `${TAG} клініка, "A"` });
  other = await c.client({ name: `${TAG} інша` });
  const add = (action: string, at: string, over: object) =>
    c.k.db.auditLog.create({
      data: {
        action: `${TAG}.${action}`,
        actor: STAFF,
        actorType: 'platform',
        organizationId: org,
        createdAt: new Date(at),
        ...over,
      },
    });
  await add('one', '2026-07-10T10:00:00.000Z', {
    reason: '=HYPERLINK("http://evil","x")',
    before: { status: 'active' },
    after: { status: 'suspended', note: 'a,b\n@x' },
    ip: '203.0.113.9',
  });
  await add('two', '2026-07-10T11:00:00.000Z', { reason: 'звичайна' });
  await add('other', '2026-07-10T12:00:00.000Z', { organizationId: other });
  // not the platform's journal
  await add('clinic', '2026-07-10T12:00:00.000Z', { actorType: 'client' });
}, 600_000);
afterAll(async () => {
  await purgeAuditLog(c.k.db, [], [STAFF, ...POOL.map((p) => p.user.email)]);
  await c.close();
});

// The limit is per user (5 a minute): the file's requests rotate over a few owners.
const POOL: { user: TestUser; cookie: string }[] = [];
let calls = 0;
async function owner(n: number) {
  while (POOL.length <= n) {
    const user = await c.k.user(`exporter${POOL.length}`, 'owner');
    POOL.push({ user, cookie: await c.k.session(user) });
  }
  return POOL[n]!;
}
const CLIENT_HEADERS = { 'x-requested-with': 'fetch' };
async function get(
  query: string,
  who: 'owner' | 'manager' | null = 'owner',
  headers: Record<string, string> = CLIENT_HEADERS,
  method: 'GET' | 'HEAD' = 'GET',
) {
  if (who !== 'owner') {
    return c.k.app.inject({
      method,
      url: `/api/platform/journal/export.csv?${query}`,
      headers: {
        origin: PLATFORM_ORIGIN,
        ...headers,
        ...(who ? { cookie: await managerCookie() } : {}),
      },
    });
  }
  const { cookie } = await owner(Math.floor(calls++ / 4));
  return c.k.app.inject({
    method,
    url: `/api/platform/journal/export.csv?${query}`,
    headers: { origin: PLATFORM_ORIGIN, cookie, ...headers },
  });
}
let manager: string | undefined;
async function managerCookie() {
  manager ??= await c.k.session(await c.k.user('exp-manager', 'manager'));
  return manager;
}
const day = 'from=2026-07-10&to=2026-07-10';

describe('GET /journal/export.csv', () => {
  it('is for the owner only', async () => {
    expect((await get(day, null)).statusCode).toBe(401);
    expect((await get(day, 'manager')).statusCode).toBe(403);
  });

  it('refuses a request that did not come from our own client (no side effect for cross-site GET)', async () => {
    const count = () => c.k.db.auditLog.count({ where: { action: 'journal.export' } });
    const before = await count();
    for (const headers of [
      {} as Record<string, string>,
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
    ]) {
      const res = await get(`action=${TAG}.one`, 'owner', headers);
      expect(res.statusCode).toBe(403);
    }
    expect(await count()).toBe(before);
    for (const headers of [{ 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'none' }]) {
      expect((await get(`action=${TAG}.one`, 'owner', headers)).statusCode).toBe(200);
    }
  });

  it('does not run, and does not journal, on HEAD', async () => {
    const before = await c.k.db.auditLog.count({ where: { action: 'journal.export' } });
    const res = await get(`action=${TAG}.one`, 'owner', CLIENT_HEADERS, 'HEAD');
    expect(res.statusCode).not.toBe(200);
    expect(await c.k.db.auditLog.count({ where: { action: 'journal.export' } })).toBe(before);
  });

  it('sends an Excel-ready UTF-8 attachment, never cached', async () => {
    const res = await get(`${day}&client=${org}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="journal-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-export-truncated']).toBe('false');
    expect(res.body.startsWith('\uFEFF"Коли (UTC)"')).toBe(true);
  });

  it('has the rows of the filters, newest first, and nobody else', async () => {
    const body = (await get(`${day}&client=${org}`)).body;
    const lines = body.split('\r\n').filter(Boolean);
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(`${TAG}.two`);
    expect(lines[2]).toContain(`${TAG}.one`);
    expect(body).not.toContain(`${TAG}.other`);
    expect(body).not.toContain(`${TAG}.clinic`);
    expect(body).toContain(`${TAG} клініка, ""A""`);
  });

  it('neutralises formulas typed into the data and keeps the rest quoted', async () => {
    const body = (await get(`action=${TAG}.one`)).body;
    expect(body).toContain(`"'=HYPERLINK(""http://evil"",""x"")"`);
    expect(body).toContain(String.raw`a,b\n@x`);
    expect(body).not.toMatch(/(^|,)"=/m);
  });

  it('exposes nothing that the list does not: no ip, no user id', async () => {
    const body = (await get(`action=${TAG}.one`)).body;
    expect(body).not.toContain('203.0.113.9');
    const list = (await c.as('owner')('GET', `/journal?action=${TAG}.one`)).json() as {
      items: object[];
    };
    expect(Object.keys(list.items[0]!)).not.toContain('ip');
  });

  it('has no token-like strings: secret keys are redacted, nothing long and random is left', async () => {
    const secret = 'A1b2C3d4'.repeat(6);
    await c.k.db.$transaction((tx) =>
      writePlatformAudit(tx, {
        actor: { id: '', email: STAFF },
        ip: null,
        action: `${TAG}.secret`,
        entity: 'test',
        organizationId: org,
        after: { apiToken: secret, nested: { password: secret, name: 'ok' } },
        reason: 'проба',
      }),
    );
    const body = (await get(`action=${TAG}.secret`)).body;
    expect(body).toContain('[redacted]');
    expect(body).not.toContain(secret);
    expect(body).not.toMatch(/[A-Za-z0-9_-]{32,}/);
  });

  it('applies the same filters as the list', async () => {
    const lines = (body: string) => body.split('\r\n').filter(Boolean).length - 1;
    expect(lines((await get(`${day}&actor=${TAG}`)).body)).toBe(3);
    expect(lines((await get(`${day}&client=${other}`)).body)).toBe(1);
    expect(lines((await get(`${day}&actorType=client`)).body)).toBe(0);
    expect(lines((await get(`to=2026-07-09&client=${org}`)).body)).toBe(0);
  });

  it('writes the export into the platform journal: filters, not rows', async () => {
    const before = await c.k.db.auditLog.count({ where: { action: 'journal.export' } });
    expect((await get(`action=${TAG}.one`)).statusCode).toBe(200);
    const row = await c.k.db.auditLog.findFirst({
      where: { action: 'journal.export', actor: { in: POOL.map((p) => p.user.email) } },
      orderBy: { createdAt: 'desc' },
    });
    expect(await c.k.db.auditLog.count({ where: { action: 'journal.export' } })).toBe(before + 1);
    expect(row).toMatchObject({
      actorType: 'platform',
      entity: 'journal',
      after: { filters: { action: `${TAG}.one` }, total: 1, truncated: false },
    });
    expect(JSON.stringify(row?.after)).not.toContain('HYPERLINK');
  });

  it.each(['from=2026-02-30', 'from=2026-07-11&to=2026-07-10', 'page=1', 'pageSize=5', 'x=1'])(
    '400 for %s',
    async (query) => {
      expect((await get(query)).statusCode).toBe(400);
    },
  );
});

describe('rate limit per user', () => {
  it('allows 5 exports a minute per account, then 429 with Retry-After; another account is not affected', async () => {
    const rl = await makeClientsKit('pjexportrl');
    try {
      const a = await rl.k.user('a', 'owner');
      const b = await rl.k.user('b', 'owner');
      const cookies = { a: await rl.k.session(a), b: await rl.k.session(b) };
      const go = (who: 'a' | 'b') =>
        rl.k.app.inject({
          method: 'GET',
          url: `/api/platform/journal/export.csv?action=${TAG}.none`,
          headers: { origin: PLATFORM_ORIGIN, cookie: cookies[who], ...CLIENT_HEADERS },
        });
      const codes: number[] = [];
      for (let i = 0; i < 7; i++) codes.push((await go('a')).statusCode);
      expect(codes).toEqual([200, 200, 200, 200, 200, 429, 429]);
      const refused = await go('a');
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
      expect((await go('b')).statusCode).toBe(200);
    } finally {
      await purgeAuditLog(rl.k.db, [], [rl.k.email('a'), rl.k.email('b')]);
      await rl.close();
    }
  });
});

describe('prepareExport: the cap and the cursor', () => {
  const rowsOf = async (limit: number) => {
    const file = await prepareExport(c.k.db, { action: `${TAG}.bulk` }, limit);
    let text = '';
    for await (const part of file.chunks()) text += part;
    return { file, reasons: text.match(/"r\d+"/g) ?? [] };
  };

  it('stops at the limit, tells that it was cut, and reads in several batches', async () => {
    const file = await prepareExport(c.k.db, { client: org }, 1);
    expect(file.total).toBeGreaterThan(1);
    expect(file.truncated).toBe(true);
    const parts: string[] = [];
    for await (const part of file.chunks()) parts.push(part);
    expect(parts.join('').split('\r\n').filter(Boolean)).toHaveLength(2);
  });

  it('reads past one batch without losing or doubling a row', async () => {
    const ids = Array.from({ length: 1005 }, (_, i) => i);
    await c.k.db.auditLog.createMany({
      data: ids.map((i) => ({
        action: `${TAG}.bulk`,
        actor: STAFF,
        actorType: 'platform' as const,
        organizationId: other,
        createdAt: new Date(Date.UTC(2026, 7, 1, 0, 0, 0, 0)),
        reason: `r${i}`,
      })),
    });
    const file = await prepareExport(c.k.db, { action: `${TAG}.bulk` });
    expect(file.total).toBe(1005);
    let text = '';
    for await (const part of file.chunks()) text += part;
    const reasons = text.match(/"r\d+"/g) ?? [];
    expect(new Set(reasons).size).toBe(1005);
    expect(reasons).toHaveLength(1005);
  });

  it.each([1000, 1001, 1003, 1004])(
    'limit %i gives exactly that many distinct rows',
    async (limit) => {
      const { file, reasons } = await rowsOf(limit);
      expect(file.truncated).toBe(true);
      expect(reasons).toHaveLength(limit);
      expect(new Set(reasons).size).toBe(limit);
    },
  );

  it('logs the failure of a later batch without any row value, and rethrows', async () => {
    let calls = 0;
    const real = c.k.db;
    const failing = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === 'auditLog') {
          return new Proxy(target.auditLog, {
            get(model, key, r) {
              if (key !== 'findMany') return Reflect.get(model, key, r) as unknown;
              return (args: Parameters<typeof model.findMany>[0]) => {
                if (++calls === 2) throw new Error('boom r5 secret-value');
                return model.findMany(args);
              };
            },
          });
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const errors: object[] = [];
    const log = { error: (o: object) => void errors.push(o), warn: () => undefined };
    const file = await prepareExport(failing, { action: `${TAG}.bulk` }, undefined, log);
    await expect(
      (async () => {
        for await (const part of file.chunks()) void part;
      })(),
    ).rejects.toThrow('boom');
    expect(errors).toEqual([{ sent: 1000, expected: 1005, errorName: 'Error' }]);
    expect(JSON.stringify(errors)).not.toContain('secret-value');
  });
});
