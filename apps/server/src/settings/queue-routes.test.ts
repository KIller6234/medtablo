// Tasks 7.1: /api/settings/queue (+ /status, /check). Roles, validation, SSRF policy, key handling
// (set-only, encrypted at rest, never returned, never journaled), audit, check limits.
import { loadConfig, type Config } from '../config.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { QueueFetcher, QueueFetchRequest } from '../queue/fetcher.js';
import { STRICT_POLICY } from '../queue/ssrf.js';
import { ORIGIN, makeKit, type Kit } from '../screens/test-kit.js';

const KEY = 'SECRET-QUEUE-KEY-0123456789';
const URL_ = '/api/settings/queue';
const body = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  url: 'http://127.0.0.1:9/queue?clinic=77&token=URLTOKEN',
  intervalSec: 10,
  listField: 'data.calls',
  ticketField: 'ticket',
  cabinetField: 'cabinet',
  ...over,
});

let calls: QueueFetchRequest[] = [];
let answer: Awaited<ReturnType<QueueFetcher>> = { kind: 'ok', json: [], httpStatus: 200 };
const fetcher: QueueFetcher = async (r) => {
  calls.push(r);
  return answer;
};

let k: Kit;
const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
beforeAll(async () => {
  k = await makeKit({ prefix: 'qset', app: { queue: { fetcher } } });
}, 600_000);
beforeEach(async () => {
  await k.db.settings.deleteMany({ where: orgs() });
  await k.reset();
  await k.app.queue.reload(k.ids.org);
  await k.app.queue.reload(k.ids.other);
  calls = [];
  answer = { kind: 'ok', json: [], httpStatus: 200 };
});
afterAll(async () => {
  await k.db.settings.deleteMany({ where: orgs() });
  await k.close();
});

const stored = (org = k.ids.org) => k.db.settings.findUnique({ where: { organizationId: org } });
const audit = () =>
  k.db.auditLog.findMany({ where: { organizationId: k.ids.org, entity: 'queue-settings' } });

describe('GET', () => {
  it('needs a session; every role reads the defaults uncached', async () => {
    expect((await k.call('GET', URL_)).statusCode).toBe(401);
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', URL_, who);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.json()).toEqual({
        enabled: false,
        url: '',
        intervalSec: 10,
        listField: '',
        ticketField: 'ticket',
        cabinetField: 'cabinet',
        keySet: false,
      });
    }
  });
  it('only an admin sees the path and query of the address (they may hold a token)', async () => {
    await k.call('PUT', URL_, 'admin', body());
    expect((await k.call('GET', URL_, 'admin')).json().url).toContain('URLTOKEN');
    for (const who of ['editor', 'viewer']) {
      const text = (await k.call('GET', URL_, who)).body;
      expect(text, who).not.toContain('URLTOKEN');
      expect(JSON.parse(text).url).toBe('http://127.0.0.1:9'); // origin only
      expect(text, who).not.toContain('/queue');
    }
  });
});

describe('PUT', () => {
  it('only an admin writes', async () => {
    expect((await k.call('PUT', URL_, undefined, body())).statusCode).toBe(401);
    for (const who of ['editor', 'viewer'])
      expect((await k.call('PUT', URL_, who, body())).statusCode, who).toBe(403);
    expect(await stored()).toBeNull();
  });

  it('saves, keeps the other sections, tells the poller, journals without the key and the path', async () => {
    const r = await k.call('PUT', URL_, 'admin', body({ apiKey: KEY }));
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toEqual({ ...body(), keySet: true });
    expect(r.body).not.toContain(KEY);
    const row = await stored();
    expect(row?.langRotation).toEqual({ langs: ['uk', 'en'], seconds: 15 });
    expect(row?.alerts).toEqual({});
    // Encrypted at rest.
    const raw = JSON.stringify(row?.queue);
    expect(raw).not.toContain(KEY);
    expect(raw).toContain('keyEnc');
    expect(k.app.queue.statusFor(k.ids.org).status).toBe('starting');
    const rows = await audit();
    expect(rows).toHaveLength(1);
    const text = JSON.stringify(rows[0]?.details);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain('URLTOKEN');
    expect(text).not.toContain('clinic=77');
    expect(text).toContain('keyChange');
    expect(JSON.stringify(k.logs)).not.toContain(KEY);
  });

  it('the key is set-only: kept when omitted, replaced, cleared', async () => {
    await k.call('PUT', URL_, 'admin', body({ apiKey: KEY }));
    const first = JSON.stringify((await stored())?.queue);
    const kept = await k.call('PUT', URL_, 'admin', body({ intervalSec: 20 }));
    expect(kept.json().keySet).toBe(true);
    expect((await stored())?.queue).toMatchObject({ keyEnc: JSON.parse(first).keyEnc });
    const swapped = await k.call('PUT', URL_, 'admin', body({ apiKey: 'another-key-0987654321' }));
    expect(swapped.json().keySet).toBe(true);
    expect(JSON.stringify((await stored())?.queue)).not.toBe(first);
    const cleared = await k.call('PUT', URL_, 'admin', body({ clearKey: true }));
    expect(cleared.json().keySet).toBe(false);
    expect(JSON.stringify((await stored())?.queue)).not.toContain('keyEnc');
    expect((await k.call('GET', URL_, 'viewer')).json().keySet).toBe(false);
  });

  it('moving the address to another host drops the stored key (it must not follow)', async () => {
    await k.call('PUT', URL_, 'admin', body({ apiKey: KEY }));
    const same = await k.call('PUT', URL_, 'admin', body({ url: 'http://127.0.0.1:9/other' }));
    expect(same.json().keySet).toBe(true);
    const moved = await k.call('PUT', URL_, 'admin', body({ url: 'http://127.0.0.1:10/other' }));
    expect(moved.json().keySet).toBe(false);
    expect(JSON.stringify((await stored())?.queue)).not.toContain('keyEnc');
    const withNew = await k.call(
      'PUT',
      URL_,
      'admin',
      body({ url: 'http://localhost:9/other', apiKey: KEY }),
    );
    expect(withNew.json().keySet).toBe(true);
  });

  it.each([
    ['interval 4', { intervalSec: 4 }],
    ['interval 31', { intervalSec: 31 }],
    ['interval 7.5', { intervalSec: 7.5 }],
    ['interval string', { intervalSec: '10' }],
    ['no ticket field', { ticketField: '' }],
    ['no cabinet field', { cabinetField: ' ' }],
    ['__proto__ path', { listField: '__proto__' }],
    ['nested __proto__', { ticketField: 'a.__proto__.b' }],
    ['constructor path', { cabinetField: 'constructor.prototype' }],
    ['long path', { listField: 'a'.repeat(101) }],
    ['enabled without url', { url: '' }],
    ['credentials in url', { url: 'http://user:pw@127.0.0.1/x' }],
    ['ftp', { url: 'ftp://127.0.0.1/x' }],
    ['huge url', { url: 'http://127.0.0.1/' + 'a'.repeat(3000) }],
    ['short key', { apiKey: 'short' }],
    ['key with a space', { apiKey: 'has a space inside' }],
    ['key with CRLF', { apiKey: 'abcdefgh\r\nX-Evil: 1' }],
    ['key and clearKey', { apiKey: KEY, clearKey: true }],
    ['unknown field', { organizationId: 'x' }],
    ['non-boolean enabled', { enabled: 'yes' }],
  ])('rejects %s with 400 and writes nothing', async (_n, over) => {
    const r = await k.call('PUT', URL_, 'admin', body(over));
    expect(r.statusCode).toBe(400);
    expect(await stored()).toBeNull();
  });

  it.each([
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.5/x',
    'http://192.168.0.1/',
    'http://[fe80::1]/',
    'http://0.0.0.0/',
  ])('refuses the internal address %s even in dev', async (url) => {
    const r = await k.call('PUT', URL_, 'admin', body({ url }));
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('queue_url_not_allowed');
    expect(await stored()).toBeNull();
  });

  it('a disabled setup may keep an empty address; an unchanged save writes and journals nothing', async () => {
    const off = body({ enabled: false, url: '' });
    expect((await k.call('PUT', URL_, 'admin', off)).statusCode).toBe(200);
    const n = (await audit()).length;
    expect((await k.call('PUT', URL_, 'admin', off)).statusCode).toBe(200);
    expect(await audit()).toHaveLength(n);
  });

  it('settings of one organization never reach another', async () => {
    await k.call('PUT', URL_, 'admin', body({ apiKey: KEY }));
    const other = await k.call('GET', URL_, 'other');
    expect(other.json()).toMatchObject({ enabled: false, url: '', keySet: false });
    expect(k.app.queue.statusFor(k.ids.other).status).toBe('off');
  });
});

describe('GET /status', () => {
  it('every role reads it; off by default; never any text of the upstream', async () => {
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', `${URL_}/status`, who);
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ status: 'off', consecutiveErrors: 0, lastError: null });
    }
    expect((await k.call('GET', `${URL_}/status`)).statusCode).toBe(401);
  });
});

describe('POST /check («Перевірити зараз»)', () => {
  const CHECK = `${URL_}/check`;
  it('admin only', async () => {
    expect((await k.call('POST', CHECK)).statusCode).toBe(401);
    for (const who of ['editor', 'viewer'])
      expect((await k.call('POST', CHECK, who)).statusCode).toBe(403);
    expect(calls).toHaveLength(0);
  });
  it('without an address: not_configured, no request', async () => {
    const r = await k.call('POST', CHECK, 'admin');
    expect(r.json()).toMatchObject({ ok: false, error: { kind: 'not_configured' } });
    expect(calls).toHaveLength(0);
  });
  it('uses the SAVED settings and key, shows the normalised calls and the field names', async () => {
    await k.call('PUT', URL_, 'admin', body({ apiKey: KEY }));
    answer = {
      kind: 'ok',
      httpStatus: 200,
      json: { data: { calls: [{ ticket: 'A1', cabinet: ' Каб. 3 ', extra: 1 }, { nope: 1 }] } },
    };
    const r = await k.call('POST', CHECK, 'admin');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      ok: true,
      httpStatus: 200,
      error: null,
      rawCount: 2,
      skipped: 1,
      fieldsSeen: ['ticket', 'cabinet', 'extra'],
      calls: [{ ticket: 'A1', cabinet: 'Каб. 3' }],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.key).toBe(KEY); // the stored key was decrypted for the request...
    expect(r.body).not.toContain(KEY); // ...and never shown
    // A check does not change the live state of the boards.
    expect(k.app.queue.statusFor(k.ids.org).status).toBe('starting');
  });
  it('a wrong shape and every fetch error are reported as a kind only', async () => {
    await k.call('PUT', URL_, 'admin', body());
    answer = { kind: 'ok', httpStatus: 200, json: { other: [] } };
    expect((await k.call('POST', CHECK, 'admin')).json()).toMatchObject({
      ok: false,
      error: { kind: 'bad_shape' },
    });
    for (const kind of [
      'unauthorized',
      'rate_limited',
      'timeout',
      'not_json',
      'too_large',
      'redirect',
      'blocked_url',
    ] as const) {
      k.clock.advance(10_000);
      answer = {
        kind: 'error',
        error: { kind, ...(kind === 'rate_limited' ? { httpStatus: 429, retryAfterSec: 7 } : {}) },
      };
      const r = await k.call('POST', CHECK, 'admin');
      expect(r.json(), kind).toMatchObject({ ok: false, error: { kind } });
    }
  });
  it('is rate limited per organization (3 s apart)', async () => {
    await k.call('PUT', URL_, 'admin', body());
    expect((await k.call('POST', CHECK, 'admin')).statusCode).toBe(200);
    const again = await k.call('POST', CHECK, 'admin');
    expect(again.statusCode).toBe(429);
    expect(again.headers['retry-after']).toBeDefined();
    expect(calls).toHaveLength(1);
    // another organization is not affected
    await k.call('PUT', URL_, 'other', body());
    expect((await k.call('POST', CHECK, 'other')).statusCode).toBe(200);
  });
  it('an unreadable key is key_unreadable, not a crash', async () => {
    await k.call('PUT', URL_, 'admin', body({ apiKey: KEY }));
    const row = await stored();
    await k.db.settings.update({
      where: { organizationId: k.ids.org },
      data: { queue: { ...(row!.queue as object), keyEnc: 'v1.AAAA.BBBB.CCCC' } },
    });
    const r = await k.call('POST', CHECK, 'admin');
    expect(r.json()).toMatchObject({ ok: false, error: { kind: 'key_unreadable' } });
    expect(calls).toHaveLength(0);
  });
});

describe('key rotation', () => {
  it('a key made with the previous secret is re-encrypted on the next save, a lost one is dropped', async () => {
    await k.call('PUT', URL_, 'admin', body({ apiKey: KEY }));
    const row = await stored();
    const q = row!.queue as { keyEnc: string };
    // re-encrypt it as if it had been made with another (previous) secret
    const { createKeyVault } = await import('../queue/vault.js');
    const plain = k.app.queueVault.decrypt(k.ids.org, q.keyEnc);
    expect(plain).toBe(KEY);
    const old = createKeyVault('p'.repeat(40)).encrypt(k.ids.org, KEY);
    expect(k.app.queueVault.isCurrent(old)).toBe(false);
    // not openable (the previous secret is not configured): the save drops it
    await k.db.settings.update({
      where: { organizationId: k.ids.org },
      data: { queue: { ...q, keyEnc: old } },
    });
    const r = await k.call('PUT', URL_, 'admin', body({ intervalSec: 12 }));
    expect(r.json().keySet).toBe(false);
    expect(JSON.stringify((await stored())?.queue)).not.toContain('keyEnc');
  });
});

describe('production-like deployment', () => {
  let strict: Kit;
  beforeAll(async () => {
    const config: Config = {
      ...loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', CORS_ORIGINS: ORIGIN }),
      queueKeySecret: undefined,
    };
    strict = await makeKit({
      prefix: 'qstr',
      app: { config, queue: { policy: STRICT_POLICY, fetcher } },
    });
  }, 600_000);
  afterAll(async () => {
    await strict.db.settings.deleteMany({
      where: { organizationId: { in: [strict.ids.org, strict.ids.other] } },
    });
    await strict.close();
  });
  it('http and loopback are refused', async () => {
    for (const url of [
      'http://queue.clinic.ua/x',
      'https://127.0.0.1/x',
      'https://localhost/x',
      'https://169.254.169.254/',
    ])
      expect((await strict.call('PUT', URL_, 'admin', body({ url }))).statusCode, url).toBe(400);
    expect(
      (await strict.call('PUT', URL_, 'admin', body({ url: 'https://queue.clinic.ua/x' })))
        .statusCode,
    ).toBe(200);
  });
  it('without QUEUE_KEY_SECRET a key cannot be saved (409), the rest can', async () => {
    const r = await strict.call(
      'PUT',
      URL_,
      'admin',
      body({ url: 'https://queue.clinic.ua/x', apiKey: KEY }),
    );
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('queue_key_unavailable');
  });
});
