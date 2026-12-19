// ADR 0029: /api/settings/embed (stored inside Settings.langRotation.embed, no schema change), the
// probe, the embed block of the player state, roles, isolation, journal, keys of other writers.
import { NO_ALERT, playerStateSchema } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildPlayerState } from '../screens/player-state.js';
import { makeKit, type Kit } from '../screens/test-kit.js';
import {
  createProbeGate,
  type HeadersResult,
  type HeadersTransport,
  type ProbeGate,
} from './embed-probe.js';

let k: Kit;
let answer: HeadersResult;
let calls: string[];
let gate: ProbeGate;
const transport: HeadersTransport = async (url) => {
  calls.push(url.href);
  return answer;
};
const gateProxy: ProbeGate = { acquire: (o) => gate.acquire(o) };
const OWN = ['admin.example.org'];
const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });

beforeAll(async () => {
  k = await makeKit({
    prefix: 'emb',
    app: {
      tickerRateLimit: { max: 1000, windowMs: 60_000 },
      embed: { transport, gate: gateProxy, rateLimit: { max: 1000, windowMs: 60_000 } },
    },
  });
}, 600_000);
beforeEach(async () => {
  await k.db.settings.deleteMany({ where: orgs() });
  await k.db.language.deleteMany({ where: orgs() });
  await k.reset();
  answer = { kind: 'response', status: 200, headers: {} };
  calls = [];
  gate = createProbeGate({ perMinute: 1000, parallel: 100 });
});
afterAll(async () => {
  await k.db.settings.deleteMany({ where: orgs() });
  await k.db.language.deleteMany({ where: orgs() });
  await k.close();
});

const URL_ = '/api/settings/embed';
const good = {
  enabled: true,
  url: 'https://news.example.com/a',
  placement: 'right',
  sizePct: 30,
  allow: ['news.example.com'],
};
const rows = (entity = 'embed') =>
  k.db.auditLog.findMany({
    where: { organizationId: k.ids.org, entity },
    orderBy: { createdAt: 'asc' },
  });
const put = (body: unknown, who = 'admin') => k.call('PUT', URL_, who, body);
const build = (alerts?: { closed: boolean }, org = k.ids.org, own: readonly string[] = OWN) =>
  buildPlayerState(
    k.db,
    { organizationId: org, floorId: null },
    Date.now(),
    undefined,
    alerts
      ? { playerAlert: async () => ({ ...NO_ALERT }), accessClosed: async () => alerts.closed }
      : undefined,
    undefined,
    own,
  );

describe('GET /api/settings/embed', () => {
  it('needs a session; every role reads the default, uncached', async () => {
    expect((await k.call('GET', URL_)).statusCode).toBe(401);
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', URL_, who);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.json()).toEqual({
        enabled: false,
        url: '',
        placement: 'right',
        sizePct: 30,
        allow: [],
      });
    }
  });
});

describe('PUT /api/settings/embed: who and what', () => {
  it('only an admin writes; editor, viewer and anonymous are refused and nothing is stored or probed', async () => {
    expect((await k.call('PUT', URL_, undefined, good)).statusCode).toBe(401);
    expect((await put(good, 'editor')).statusCode).toBe(403);
    expect((await put(good, 'viewer')).statusCode).toBe(403);
    expect(await k.db.settings.count({ where: orgs() })).toBe(0);
    expect(calls).toEqual([]);
    expect((await put(good, 'admin2')).statusCode).toBe(200);
  });

  it('saves, probes once, reads back (also by an editor and a viewer); another organization sees nothing', async () => {
    const r = await put(good);
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toMatchObject({ ...good, probe: { state: 'ok' } });
    expect(calls).toEqual(['https://news.example.com/a']);
    for (const who of ['editor', 'viewer']) {
      expect((await k.call('GET', URL_, who)).json()).toMatchObject({
        ...good,
        probe: { state: 'ok' },
      });
    }
    expect((await k.call('GET', URL_, 'other')).json()).toMatchObject({ enabled: false, url: '' });
    expect((await build(undefined, k.ids.other)).embed).toBeUndefined();
    expect((await put({ ...good, enabled: false }, 'other')).statusCode).toBe(200);
    expect((await k.call('GET', URL_, 'admin')).json()).toMatchObject(good);
  });

  it('normalizes the address and the allowlist', async () => {
    const r = await put({
      ...good,
      url: ' HTTPS://News.Example.com/a#frag ',
      allow: ['News.Example.COM', 'news.example.com.', '*.clinic.org.ua'],
    });
    expect(r.json()).toMatchObject({
      url: 'https://news.example.com/a',
      allow: ['news.example.com', '*.clinic.org.ua'],
    });
  });

  it('stores the result of the probe, not the technical reason on the board', async () => {
    answer = { kind: 'response', status: 200, headers: { 'x-frame-options': 'DENY' } };
    const r = await put(good);
    expect(r.json().probe).toMatchObject({ state: 'blocked', reason: 'x-frame-options' });
    const s = playerStateSchema.parse(await build());
    expect(s.embed?.probe?.state).toBe('blocked');
    expect(JSON.stringify(s.embed)).not.toContain('x-frame-options');
  });
});

describe('PUT: refusals (400, nothing stored, nothing requested)', () => {
  const bad: [string, object][] = [
    ['an unknown key', { ...good, extra: 1 }],
    ['the server-owned probe', { ...good, probe: { state: 'ok', at: new Date().toISOString() } }],
    ['a missing key', { enabled: true }],
    ['http', { ...good, url: 'http://news.example.com/' }],
    ['javascript:', { ...good, url: 'javascript:alert(1)' }],
    ['data:', { ...good, url: 'data:text/html,x' }],
    ['a port', { ...good, url: 'https://news.example.com:8443/' }],
    ['userinfo', { ...good, url: 'https://a@news.example.com/' }],
    ['an ip', { ...good, url: 'https://127.0.0.1/', allow: ['news.example.com'] }],
    ['an address off the list', { ...good, url: 'https://elsewhere.org/' }],
    ['our own host', { ...good, url: 'https://admin.example.org/', allow: ['news.example.com'] }],
    ['our own registrable domain', { ...good, url: 'https://www.example.org/' }],
    ['an own host in the allowlist', { ...good, allow: ['news.example.com', 'admin.example.org'] }],
    ['a wildcard of our domain', { ...good, allow: ['*.example.org'] }],
    ['a wildcard on a public suffix', { ...good, allow: ['*.com.ua'] }],
    ['a bad entry', { ...good, allow: ['https://news.example.com'] }],
    ['21 entries', { ...good, allow: Array.from({ length: 21 }, (_, i) => `s${i}.example.com`) }],
    ['a too long address', { ...good, url: `https://news.example.com/${'a'.repeat(2049)}` }],
    ['a bad size', { ...good, sizePct: 90 }],
    ['a bad place', { ...good, placement: 'left' }],
    ['an enabled block without an address', { ...good, url: '' }],
  ];
  it.each(bad)('%s', async (_n, body) => {
    const r = await put(body);
    expect(r.statusCode).toBe(400);
    expect(await k.db.settings.count({ where: orgs() })).toBe(0);
    expect(calls).toEqual([]);
    expect(await rows()).toHaveLength(0);
  });

  it('says which part is wrong, in Ukrainian, with a stable code', async () => {
    const r = await put({ ...good, url: 'https://admin.example.org/' });
    expect(r.json().error).toMatchObject({
      code: 'invalid_embed',
      details: [{ path: 'url', code: 'own_host' }],
    });
    expect(r.json().error.message).toMatch(/[а-яіїєґ]/i);
  });

  it('a switched-off block keeps an off-list address but never a hostile one', async () => {
    expect((await put({ ...good, enabled: false, url: 'https://elsewhere.org/' })).statusCode).toBe(
      200,
    );
    expect(
      (await put({ ...good, enabled: false, url: 'https://admin.example.org/' })).statusCode,
    ).toBe(400);
    expect(calls).toEqual([]);
  });
});

describe('PUT: probing rules', () => {
  it('the same values again: no write, no probe, no journal row', async () => {
    await put(good);
    const before = (await rows()).length;
    const r = await put(good);
    expect(r.statusCode).toBe(200);
    expect(calls).toHaveLength(1);
    expect(await rows()).toHaveLength(before);
  });

  it('a size outside the range of the place is refused with a readable message (right 30, bottom 35)', async () => {
    for (const body of [
      { ...good, placement: 'right', sizePct: 31 },
      { ...good, placement: 'bottom', sizePct: 36 },
      { ...good, placement: 'bottom', sizePct: 19 },
    ]) {
      const r = await put(body);
      expect(r.statusCode).toBe(400);
      expect(JSON.stringify(r.json())).toContain('Розмір поза допустимим діапазоном');
    }
    expect((await put({ ...good, placement: 'bottom', sizePct: 35 })).statusCode).toBe(200);
  });

  it('only the layout changes: the old result stays, no new request', async () => {
    await put(good);
    const r = await put({ ...good, placement: 'bottom', sizePct: 25 });
    expect(r.json()).toMatchObject({ placement: 'bottom', sizePct: 25, probe: { state: 'ok' } });
    expect(calls).toHaveLength(1);
  });

  it('a new address or a changed list probes again; switching off drops the result', async () => {
    await put(good);
    await put({ ...good, url: 'https://news.example.com/b' });
    await put({
      ...good,
      url: 'https://news.example.com/b',
      allow: ['news.example.com', '*.clinic.org.ua'],
    });
    expect(calls).toHaveLength(3);
    const off = await put({ ...good, enabled: false });
    expect(off.json().probe).toBeUndefined();
    expect(calls).toHaveLength(3);
    await put(good);
    expect(calls).toHaveLength(4);
  });

  it('states other than ok are stored as they are', async () => {
    const cases: [HeadersResult, string][] = [
      [{ kind: 'error', reason: 'timeout' }, 'unreachable'],
      [
        { kind: 'response', status: 302, headers: { location: 'https://evil.example.org/' } },
        'redirect_off_list',
      ],
    ];
    for (const [i, [a, state]] of cases.entries()) {
      answer = a;
      await put({ ...good, url: `https://news.example.com/${i}` });
      expect((await k.call('GET', URL_, 'admin')).json().probe.state).toBe(state);
    }
  });

  it('the probe limit does not fail the save: it is stored without a result', async () => {
    gate = createProbeGate({ perMinute: 0, parallel: 1 });
    const r = await put(good);
    expect(r.statusCode).toBe(200);
    expect(r.json().probe).toBeUndefined();
    expect(calls).toEqual([]);
  });
});

describe('POST /api/settings/embed/probe', () => {
  const PROBE = `${URL_}/probe`;
  it('only an admin; others are refused before any request', async () => {
    await put(good);
    calls = [];
    expect((await k.call('POST', PROBE, undefined)).statusCode).toBe(401);
    expect((await k.call('POST', PROBE, 'editor')).statusCode).toBe(403);
    expect((await k.call('POST', PROBE, 'viewer')).statusCode).toBe(403);
    expect(calls).toEqual([]);
  });

  it('there is nothing to check without a saved address', async () => {
    const r = await k.call('POST', PROBE, 'admin');
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('nothing_to_probe');
    expect(calls).toEqual([]);
  });

  it('checks the SAVED address (never one from the request), stores and journals the result by host only', async () => {
    await put({ ...good, url: 'https://news.example.com/secret/path?token=abc123' });
    answer = {
      kind: 'response',
      status: 200,
      headers: { 'content-security-policy': "frame-ancestors 'none'" },
    };
    const r = await k.call('POST', PROBE, 'admin');
    expect(r.statusCode).toBe(200);
    expect(r.json().probe).toMatchObject({ state: 'blocked', reason: 'frame-ancestors' });
    expect(calls.at(-1)).toBe('https://news.example.com/secret/path?token=abc123');
    expect((await k.call('GET', URL_, 'viewer')).json().probe.state).toBe('blocked');
    const probes = (await rows()).filter((x) => x.action === 'embed.probe');
    expect(probes).toHaveLength(1);
    expect(probes[0]!.details).toMatchObject({ state: 'blocked', host: 'news.example.com' });
  });

  it('answers 429 over the limit and when too many run at once', async () => {
    await put(good);
    gate = createProbeGate({ perMinute: 0, parallel: 1 });
    const r = await k.call('POST', PROBE, 'admin');
    expect(r.statusCode).toBe(429);
    gate = createProbeGate({ perMinute: 10, parallel: 0 });
    expect((await k.call('POST', PROBE, 'admin')).statusCode).toBe(429);
  });

  it('is isolated per organization', async () => {
    await put(good);
    calls = [];
    expect((await k.call('POST', PROBE, 'other')).statusCode).toBe(400);
    expect(calls).toEqual([]);
  });
});

describe('journal', () => {
  it('records the changed fields and the host, the allowlist entries in full, never the path or the query', async () => {
    await put({ ...good, url: 'https://news.example.com/secret/path?token=abc123' });
    await put({
      ...good,
      url: 'https://news.example.com/secret/path?token=abc123',
      allow: ['news.example.com', '*.clinic.org.ua'],
    });
    await put({
      ...good,
      url: 'https://news.example.com/secret/path?token=abc123',
      allow: ['news.example.com'],
    });
    const all = await rows();
    const text = JSON.stringify(all.map((r) => r.details));
    for (const secret of ['secret', 'token', 'abc123', '/path']) expect(text).not.toContain(secret);
    const update = all.filter((r) => r.action === 'embed.update');
    expect(update.length).toBeGreaterThanOrEqual(2);
    expect(update[0]!.details).toMatchObject({ host: 'news.example.com' });
    const add = all
      .filter((r) => r.action === 'embed.allow.add')
      .map((r) => (r.details as { entry: string }).entry);
    expect(add).toEqual(['news.example.com', '*.clinic.org.ua']);
    const removed = all
      .filter((r) => r.action === 'embed.allow.remove')
      .map((r) => (r.details as { entry: string }).entry);
    expect(removed).toEqual(['*.clinic.org.ua']);
    // The account `put` signs in with: the kit has a second admin in the same clinic.
    const actor = await k.db.user.findUniqueOrThrow({ where: { login: 'emb-admin' } });
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((r) => r.userId === actor.id)).toBe(true);
  });
});

describe('the key lives next to the others', () => {
  it('the rotation save keeps the block, and the block save keeps the rotation, ticker and switches', async () => {
    await k.call('PUT', '/api/settings/ticker', 'admin', {
      enabled: true,
      speed: 'fast',
      texts: { uk: 'Текст' },
    });
    await k.call('PUT', '/api/settings/lang-rotation', 'admin', { nightReload: false });
    await k.call('PUT', '/api/settings/lang-rotation', 'admin', { langs: ['uk'], seconds: 20 });
    await put(good);
    await k.call('PUT', '/api/settings/lang-rotation', 'admin', { langs: ['uk'], seconds: 25 });
    const row = await k.db.settings.findFirstOrThrow({ where: { organizationId: k.ids.org } });
    expect(row.langRotation).toMatchObject({
      langs: ['uk'],
      seconds: 25,
      nightReload: false,
      ticker: { enabled: true, speed: 'fast' },
      embed: { enabled: true, url: good.url, probe: { state: 'ok' } },
    });
    expect((await k.call('GET', URL_, 'admin')).json()).toMatchObject(good);
  });

  it('concurrent writers of the ticker and of the block both survive', async () => {
    await Promise.all([
      k.call('PUT', '/api/settings/ticker', 'admin', {
        enabled: true,
        speed: 'slow',
        texts: { uk: 'Рядок' },
      }),
      put(good, 'admin2'),
      k.call('PUT', '/api/settings/lang-rotation', 'admin', { nightReload: false }),
    ]);
    const row = await k.db.settings.findFirstOrThrow({ where: { organizationId: k.ids.org } });
    expect(row.langRotation).toMatchObject({
      nightReload: false,
      ticker: { speed: 'slow' },
      embed: { enabled: true },
    });
  });
});

describe('player state', () => {
  it('has no block by default or when switched off', async () => {
    expect((await build()).embed).toBeUndefined();
    await put({ ...good, enabled: false });
    expect((await build()).embed).toBeUndefined();
  });

  it('carries the address, layout and allowlist, and passes the shared schema', async () => {
    await put({ ...good, placement: 'bottom', sizePct: 35 });
    const body = await build();
    expect(body.embed).toMatchObject({
      url: good.url,
      placement: 'bottom',
      sizePct: 35,
      allow: ['news.example.com'],
      probe: { state: 'ok' },
    });
    expect(playerStateSchema.parse(body).embed).toEqual(body.embed);
  });

  it('closed access: no block; open: it stays', async () => {
    await put(good);
    expect((await build({ closed: true })).embed).toBeUndefined();
    expect((await build({ closed: false })).embed).toBeDefined();
  });

  it('a stored address that no longer passes the rules never reaches a board', async () => {
    // Written behind the API (an older rule set, or a host added to the configuration later).
    await put(good);
    expect((await build()).embed).toBeDefined();
    expect((await build(undefined, k.ids.org, ['news.example.com'])).embed).toBeUndefined();
    await k.db.settings.updateMany({
      where: { organizationId: k.ids.org },
      data: {
        langRotation: {
          embed: { ...good, url: 'https://admin.example.org/', allow: ['admin.example.org'] },
        },
      },
    });
    expect((await build()).embed).toBeUndefined();
    await k.db.settings.updateMany({
      where: { organizationId: k.ids.org },
      data: { langRotation: { embed: { ...good, url: 'javascript:alert(1)' } } },
    });
    expect((await build()).embed).toBeUndefined();
  });

  it('reaches the screen through the API after a change, and leaves it when switched off', async () => {
    const s = await k.pairScreen('Т', null);
    await put(good);
    const r = await k.player('GET', '/api/player/state', { token: s.token, bumpFirst: true });
    expect(r.json().embed).toMatchObject({ url: good.url });
    await put({ ...good, enabled: false });
    const r2 = await k.player('GET', '/api/player/state', { token: s.token, bumpFirst: true });
    expect(r2.json().embed).toBeUndefined();
  });
});
