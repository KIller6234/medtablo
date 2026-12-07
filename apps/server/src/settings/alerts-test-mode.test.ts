// Task 6.6: POST /api/settings/alerts/test (admin and editor, rate limited, journaled, auto-expiring).
import type { PlayerState } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';

let k: Kit;
const published: string[] = [];
beforeAll(async () => {
  k = await makeKit({
    prefix: 'altest',
    app: {
      realtime: {
        debounceMs: 5,
        maxWaitMs: 20,
        publish: (org: string) => void published.push(org),
      },
    },
  });
}, 600_000);
const wipe = async () => {
  const where = { organizationId: { in: [k.ids.org, k.ids.other] } };
  await k.db.auditLog.deleteMany({ where: { ...where, entity: 'alert' } });
};
beforeEach(async () => {
  await wipe();
  await k.reset();
  published.length = 0;
  k.app.alertTestLimiter.reset();
  await k.app.alerts.setTest(k.ids.org, null, { actor: 'test' });
  await k.app.alerts.setTest(k.ids.other, null, { actor: 'test' });
  await k.app.alerts.idle(); // the journal rows of the ends above are written asynchronously
  await wipe();
});
afterAll(async () => {
  await wipe();
  await k.close();
});

const URL = '/api/settings/alerts/test';
const status = (who = 'admin') => k.call('GET', '/api/settings/alerts/status', who);
const state = (token: string, etag?: string) =>
  k.player('GET', '/api/player/state', { token, headers: etag ? { 'if-none-match': etag } : {} });
const alertOf = (r: { json(): unknown }) => (r.json() as PlayerState).alert!;
const journal = async (org = k.ids.org) => {
  await k.app.alerts.idle();
  return k.db.auditLog.findMany({
    where: { organizationId: org, entity: 'alert' },
    orderBy: { createdAt: 'asc' },
  });
};
const settle = () => new Promise((r) => setTimeout(r, 60));

describe('POST /api/settings/alerts/test', () => {
  it('needs a session and the admin or editor role', async () => {
    expect((await k.call('POST', URL, undefined, { mode: 'red' })).statusCode).toBe(401);
    expect((await k.call('POST', URL, 'viewer', { mode: 'red' })).statusCode).toBe(403);
    expect((await status()).json().testActiveUntil).toBeNull();
  });

  it('the editor starts a test and stops it; the journal names the editor (SPEC 6.6.3)', async () => {
    expect((await k.call('POST', URL, 'editor', { mode: 'red' })).statusCode).toBe(200);
    expect((await status()).json()).toMatchObject({ level: 'red', source: 'test' });
    expect((await k.call('POST', URL, 'editor', { mode: 'yellow' })).statusCode).toBe(429);
    expect((await k.call('POST', URL, 'editor', { mode: 'off' })).statusCode).toBe(200);
    expect((await journal()).map((r) => r.actor)).toEqual(['altest-editor', 'altest-editor']);
  });

  it.each([
    ['unknown mode', { mode: 'blue' }],
    ['missing mode', {}],
    ['extra field', { mode: 'red', level: 'red' }],
    ['not a string', { mode: 1 }],
  ])('rejects %s with 400 and starts nothing', async (_n, payload) => {
    expect((await k.call('POST', URL, 'admin', payload)).statusCode).toBe(400);
    expect((await status()).json().level).toBe('none');
  });

  it('start: answers with the end time, the board gets a fresh state with source test, sockets are told', async () => {
    const s = await k.pairScreen('A');
    const first = await state(s.token);
    const etag = first.headers.etag as string;
    const v = k.app.changes.versions.get(k.ids.org);
    const r = await k.call('POST', URL, 'admin', { mode: 'red' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const body = r.json();
    expect(body).toMatchObject({ level: 'red', source: 'test' });
    const left = Date.parse(body.testActiveUntil) - Date.now();
    expect(left).toBeGreaterThan(9 * 60_000);
    expect(left).toBeLessThanOrEqual(10 * 60_000);
    expect(k.app.changes.versions.get(k.ids.org)).toBeGreaterThan(v);
    await settle();
    expect(published).toContain(k.ids.org);
    const next = await state(s.token, etag);
    expect(next.statusCode, 'a stale 304 would hide the test').toBe(200);
    expect(alertOf(next)).toMatchObject({ level: 'red', source: 'test' });
    const st = (await status('viewer')).json();
    expect(st).toMatchObject({
      level: 'red',
      source: 'test',
      testActiveUntil: body.testActiveUntil,
    });
  });

  it('yellow, then red, then "off" journal start, change and end with the admin as actor', async () => {
    expect((await k.call('POST', URL, 'admin', { mode: 'yellow' })).statusCode).toBe(200);
    k.app.alertTestLimiter.reset(); // the 30 s gap between starts is covered by its own tests
    expect((await k.call('POST', URL, 'admin', { mode: 'red' })).statusCode).toBe(200);
    const off = await k.call('POST', URL, 'admin', { mode: 'off' });
    expect(off.json()).toMatchObject({ level: 'none', testActiveUntil: null });
    const rows = await journal();
    expect(rows.map((r) => r.action)).toEqual(['alert_start', 'alert_change', 'alert_end']);
    for (const r of rows) {
      expect(r.actor).toBe('altest-admin');
      expect(r.userId).not.toBeNull();
      expect(r.details).toMatchObject({ source: 'test' });
    }
    // the generic request journal does not add a second row for the same action
    const generic = await k.db.auditLog.count({
      where: { organizationId: k.ids.org, details: { path: ['route'], equals: URL } },
    });
    expect(generic).toBe(0);
  });

  it('"off" with no test running changes and journals nothing', async () => {
    const v = k.app.changes.versions.get(k.ids.org);
    expect((await k.call('POST', URL, 'admin', { mode: 'off' })).statusCode).toBe(200);
    expect(k.app.changes.versions.get(k.ids.org)).toBe(v);
    expect(await journal()).toHaveLength(0);
  });

  it('a test of one organization is never visible to another', async () => {
    const mine = await k.pairScreen('mine');
    await k.call('POST', URL, 'admin', { mode: 'red' });
    expect(alertOf(await state(mine.token))).toMatchObject({ level: 'red', source: 'test' });
    expect(await k.app.alerts.playerAlert(k.ids.other)).toMatchObject({
      level: 'none',
      source: 'api',
    });
    expect((await status('other')).json()).toMatchObject({ level: 'none', testActiveUntil: null });
    expect(await journal(k.ids.other)).toHaveLength(0);
  });

  it('starts are 30 s apart (429 + Retry-After); «Відбій» is never counted or blocked', async () => {
    expect((await k.call('POST', URL, 'admin', { mode: 'red' })).statusCode).toBe(200);
    const again = await k.call('POST', URL, 'admin', { mode: 'yellow' });
    expect(again.statusCode).toBe(429);
    expect(again.json().error.code).toBe('test_rate_limit');
    expect(Number(again.headers['retry-after'])).toBeGreaterThan(0);
    expect(again.json().error.message).toMatch(/30 секунд/);
    // the refused start changed nothing
    expect((await status()).json().level).toBe('red');
    // flicker on/off/on/off: only the starts are limited, every «Відбій» works
    for (let i = 0; i < 4; i++) {
      expect((await k.call('POST', URL, 'admin', { mode: 'off' })).statusCode, `off ${i}`).toBe(
        200,
      );
    }
    expect((await status()).json().level).toBe('none');
    // right after the stop a new start is still held back (the gap counts from the last start)
    expect((await k.call('POST', URL, 'admin', { mode: 'red' })).statusCode).toBe(429);
    // another organization has its own budget
    expect((await k.call('POST', URL, 'other', { mode: 'red' })).statusCode).toBe(200);
  });

  it('a repeated start of the same level does not extend the deadline', async () => {
    const first = (await k.call('POST', URL, 'admin', { mode: 'red' })).json().testActiveUntil;
    k.app.alertTestLimiter.reset();
    const second = await k.call('POST', URL, 'admin', { mode: 'red' });
    expect(second.json().testActiveUntil).toBe(first);
    expect((await journal()).map((r) => r.action)).toEqual(['alert_start']);
  });
});
