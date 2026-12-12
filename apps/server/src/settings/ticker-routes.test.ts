// Task D1: /api/settings/ticker (stored inside Settings.langRotation.ticker, no schema change),
// the ticker block of the player state, isolation, audit, access modes.
import { NO_ALERT, playerStateSchema } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildPlayerState } from '../screens/player-state.js';
import { makeKit, type Kit } from '../screens/test-kit.js';

let k: Kit;
const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
beforeAll(async () => {
  k = await makeKit({
    prefix: 'tick',
    app: { tickerRateLimit: { max: 1000, windowMs: 60_000 } },
  });
}, 600_000);
beforeEach(async () => {
  await k.db.settings.deleteMany({ where: orgs() });
  await k.db.language.deleteMany({ where: orgs() });
  await k.reset();
});
afterAll(async () => {
  await k.db.settings.deleteMany({ where: orgs() });
  await k.db.language.deleteMany({ where: orgs() });
  await k.close();
});

const URL_ = '/api/settings/ticker';
const good = { enabled: true, speed: 'fast', texts: { uk: 'Прийом без черги', en: 'Walk-in' } };
const full = { ...good, floorIds: [] as string[], from: null, to: null };
const audit = () =>
  k.db.auditLog.findMany({ where: { organizationId: k.ids.org, entity: 'ticker' } });
const build = (alerts?: { closed: boolean }, org = k.ids.org) =>
  buildPlayerState(
    k.db,
    { organizationId: org, floorId: null },
    Date.now(),
    undefined,
    alerts
      ? { playerAlert: async () => ({ ...NO_ALERT }), accessClosed: async () => alerts.closed }
      : undefined,
  );

describe('GET/PUT /api/settings/ticker', () => {
  it('needs a session; every role reads the default uncached', async () => {
    expect((await k.call('GET', URL_)).statusCode).toBe(401);
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', URL_, who);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.json()).toEqual({
        enabled: false,
        speed: 'normal',
        texts: {},
        floorIds: [],
        from: null,
        to: null,
      });
    }
  });

  it('admin and editor write; viewer and anonymous are refused and nothing is stored', async () => {
    expect((await k.call('PUT', URL_, undefined, good)).statusCode).toBe(401);
    expect((await k.call('PUT', URL_, 'viewer', good)).statusCode).toBe(403);
    expect(await k.db.settings.count({ where: orgs() })).toBe(0);
    expect((await k.call('PUT', URL_, 'editor', good)).statusCode).toBe(200);
    expect((await k.call('GET', URL_, 'viewer')).statusCode).toBe(200);
  });

  it('saves, reads back, trims, drops empty texts; the journal has lengths only', async () => {
    const r = await k.call('PUT', URL_, 'admin', {
      ...good,
      texts: { ...good.texts, de: '   ' },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual(full);
    expect((await k.call('GET', URL_, 'viewer')).json()).toEqual(full);
    const rows = await audit();
    expect(rows).toHaveLength(1);
    const text = JSON.stringify(rows[0]!.details);
    expect(text).not.toContain('Прийом');
    expect(text).not.toContain('Walk-in');
    expect(rows[0]!.details).toMatchObject({ enabled: { from: false, to: true } });
  });

  it('same values again: no write and no journal row', async () => {
    await k.call('PUT', URL_, 'admin', good);
    await k.call('PUT', URL_, 'admin', good);
    expect(await audit()).toHaveLength(1);
  });

  it('rejects bad bodies with 400', async () => {
    const bad = [
      { ...good, speed: 'turbo' },
      { ...good, extra: 1 },
      { ...good, texts: { uk: 'я'.repeat(301) } },
      { ...good, texts: { uk: 'a‮b' } },
      { ...good, texts: { 'EN!': 'x' } },
      { enabled: true },
    ];
    for (const b of bad) expect((await k.call('PUT', URL_, 'admin', b)).statusCode).toBe(400);
    expect(await k.db.settings.count({ where: orgs() })).toBe(0);
  });

  it('keeps markup as plain text (the board renders text, never HTML)', async () => {
    const r = await k.call('PUT', URL_, 'admin', {
      ...good,
      texts: { uk: '<img src=x onerror=alert(1)>' },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().texts.uk).toBe('<img src=x onerror=alert(1)>');
  });

  it('is isolated per organization', async () => {
    await k.call('PUT', URL_, 'admin', good);
    expect((await k.call('GET', URL_, 'other')).json()).toEqual({
      enabled: false,
      speed: 'normal',
      texts: {},
      floorIds: [],
      from: null,
      to: null,
    });
    expect((await build(undefined, k.ids.other)).ticker).toBeUndefined();
  });

  it('the language rotation save keeps the ticker (and the ticker save keeps the rotation)', async () => {
    await k.call('PUT', URL_, 'admin', good);
    await k.call('PUT', '/api/settings/lang-rotation', 'admin', { langs: ['uk'], seconds: 20 });
    expect((await k.call('GET', URL_, 'admin')).json()).toEqual(full);
    await k.call('PUT', URL_, 'admin', { ...good, speed: 'slow' });
    expect((await k.call('GET', '/api/settings/lang-rotation', 'admin')).json()).toMatchObject({
      langs: ['uk'],
      seconds: 20,
    });
  });
});

describe('player state', () => {
  beforeEach(async () => {
    await k.db.language.create({
      data: { organizationId: k.ids.org, code: 'en', name: 'English' },
    });
    await k.db.language.create({
      data: { organizationId: k.ids.org, code: 'de', name: 'Deutsch' },
    });
  });
  it('has no ticker by default, when disabled or without texts', async () => {
    expect((await build()).ticker).toBeUndefined();
    await k.call('PUT', URL_, 'admin', { ...good, enabled: false });
    expect((await build()).ticker).toBeUndefined();
    await k.call('PUT', URL_, 'admin', { enabled: true, speed: 'fast', texts: {} });
    expect((await build()).ticker).toBeUndefined();
  });

  it('carries uk and the rotation languages only, and passes the shared schema', async () => {
    await k.call('PUT', URL_, 'admin', {
      ...good,
      texts: { ...good.texts, de: 'Hallo' },
    });
    const body = await build();
    expect(body.ticker).toEqual({ speed: 'fast', texts: good.texts });
    expect(playerStateSchema.parse(body).ticker).toEqual(body.ticker);
  });

  it('closed access: no ticker; open (reader says not closed): ticker stays', async () => {
    await k.call('PUT', URL_, 'admin', good);
    expect((await build({ closed: true })).ticker).toBeUndefined();
    expect((await build({ closed: false })).ticker).toBeDefined();
  });

  it('reaches the screen through the API after a change', async () => {
    const s = await k.pairScreen('Т', null);
    await k.call('PUT', URL_, 'admin', good);
    const r = await k.player('GET', '/api/player/state', { token: s.token, bumpFirst: true });
    expect(r.json().ticker).toEqual({ speed: 'fast', texts: good.texts });
    await k.call('PUT', URL_, 'admin', { ...good, enabled: false });
    const r2 = await k.player('GET', '/api/player/state', { token: s.token, bumpFirst: true });
    expect(r2.json().ticker).toBeUndefined();
  });
});

describe('period and zones', () => {
  const buildFor = (floorId: string | null) =>
    buildPlayerState(k.db, { organizationId: k.ids.org, floorId }, Date.now());
  const put = (patch: object, who = 'admin') => k.call('PUT', URL_, who, { ...good, ...patch });

  it('stores and reads a period; the board gets ISO instants', async () => {
    const r = await put({ from: '2099-01-15T12:00', to: '2099-07-15T12:00' });
    expect(r.statusCode).toBe(200);
    expect((await k.call('GET', URL_, 'viewer')).json()).toMatchObject({
      from: '2099-01-15T12:00',
      to: '2099-07-15T12:00',
    });
    expect((await build()).ticker).toMatchObject({
      from: '2099-01-15T10:00:00.000Z',
      to: '2099-07-15T09:00:00.000Z',
    });
  });

  it('refuses end before start, impossible dates and over-long periods with 400', async () => {
    for (const p of [
      { from: '2099-01-15T12:00', to: '2099-01-15T12:00' },
      { from: '2099-01-15T12:00', to: '2099-01-14T12:00' },
      { from: '2099-02-30T12:00' },
      { from: '2099-01-01T00:00', to: '2101-01-01T00:00' },
    ])
      expect((await put(p)).statusCode).toBe(400);
    expect(await k.db.settings.count({ where: orgs() })).toBe(0);
  });

  it('an ended period still travels: the board judges it by its own clock', async () => {
    await put({ from: '2020-01-15T10:00', to: '2020-01-15T12:00' });
    expect((await build()).ticker).toMatchObject({ to: '2020-01-15T10:00:00.000Z' });
  });

  it('zones: a floor screen needs its floor, an all-floors screen any floor; foreign floors are refused', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    const foreign = await k.floor(1, k.ids.other);
    expect((await put({ floorIds: [foreign] })).statusCode).toBe(422);
    expect((await put({ floorIds: [f1, 'no-such-floor'] })).statusCode).toBe(422);
    expect((await put({ floorIds: [f1] })).statusCode).toBe(200);
    expect((await buildFor(f1)).ticker).toBeDefined();
    expect((await buildFor(f2)).ticker).toBeUndefined();
    expect((await buildFor(null)).ticker).toBeDefined();
    expect((await put({ floorIds: [] })).statusCode).toBe(200);
    expect((await buildFor(f2)).ticker).toBeDefined();
  });

  it('a deleted floor: GET keeps the raw ids, PUT of them is 422, the state prunes them and never widens to all screens', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await put({ floorIds: [f1, f2] });
    await k.db.floor.delete({ where: { id: f1 } });
    expect((await k.call('GET', URL_, 'viewer')).json().floorIds).toEqual([f1, f2]);
    expect((await put({ floorIds: [f1, f2] })).statusCode).toBe(422);
    expect((await buildFor(f2)).ticker).toBeDefined();
    expect((await buildFor(null)).ticker).toBeDefined();
    await k.db.floor.delete({ where: { id: f2 } });
    const g = await k.floor(3);
    expect((await buildFor(g)).ticker).toBeUndefined();
    expect((await buildFor(null)).ticker).toBeUndefined();
    expect((await put({ floorIds: [] })).statusCode).toBe(200);
    expect((await buildFor(g)).ticker).toBeDefined();
  });

  it('an editor may change them, a viewer may not; the journal has no text and no raw ids', async () => {
    expect((await put({ from: '2099-01-15T12:00' }, 'viewer')).statusCode).toBe(403);
    const f1 = await k.floor(1);
    await put({ floorIds: [f1], from: '2099-01-15T12:00' });
    const text = JSON.stringify((await audit())[0]!.details);
    expect(text).toContain('floors');
    expect(text).not.toContain(f1);
  });
});
