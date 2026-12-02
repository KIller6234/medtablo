import { playerStateSchema } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'appr' });
}, 600_000);
beforeEach(async () => {
  await k.db.organization.updateMany({
    where: { id: { in: [k.ids.org, k.ids.other] } },
    data: { theme: 'blue', largeText: false },
  });
  await k.reset();
});
afterAll(async () => {
  await k.close();
});

const put = (who: string | undefined, payload: unknown) =>
  k.call('PUT', '/api/appearance', who, payload);

describe('GET /api/appearance', () => {
  it('needs a session', async () => {
    expect((await k.call('GET', '/api/appearance')).statusCode).toBe(401);
  });
  it('every role reads the defaults, uncached', async () => {
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', '/api/appearance', who);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.json()).toEqual({ theme: 'blue', largeText: false });
    }
  });
  it('an unknown stored theme is reported as blue', async () => {
    await k.db.organization.update({ where: { id: k.ids.org }, data: { theme: 'light' } });
    expect((await k.call('GET', '/api/appearance', 'viewer')).json()).toEqual({
      theme: 'blue',
      largeText: false,
    });
  });
});

describe('PUT /api/appearance', () => {
  it('admin saves, the next GET returns it', async () => {
    for (const [who, theme, largeText] of [
      ['admin', 'green', true],
      ['admin2', 'contrast', false],
    ] as const) {
      const r = await put(who, { theme, largeText });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual({ theme, largeText });
      expect((await k.call('GET', '/api/appearance', 'viewer')).json()).toEqual({
        theme,
        largeText,
      });
    }
  });
  it('editor, viewer and anonymous cannot write', async () => {
    expect((await put('editor', { theme: 'green', largeText: true })).statusCode).toBe(403);
    expect((await put('viewer', { theme: 'green', largeText: true })).statusCode).toBe(403);
    expect((await put(undefined, { theme: 'green', largeText: true })).statusCode).toBe(401);
    expect((await k.call('GET', '/api/appearance', 'viewer')).json()).toEqual({
      theme: 'blue',
      largeText: false,
    });
  });
  it('rejects invalid bodies', async () => {
    for (const bad of [
      { theme: 'pink', largeText: false },
      { theme: 'green' },
      { largeText: true },
      { theme: 'green', largeText: 1 },
      { theme: 'green', largeText: true, organizationId: k.ids.other },
      {},
    ]) {
      const r = await put('admin', bad);
      expect(r.statusCode, JSON.stringify(bad)).toBe(400);
    }
  });
  it('writes only the own organization', async () => {
    await put('admin', { theme: 'green', largeText: true });
    const other = await k.db.organization.findUniqueOrThrow({ where: { id: k.ids.other } });
    expect([other.theme, other.largeText]).toEqual(['blue', false]);
    expect((await k.call('GET', '/api/appearance', 'other')).json()).toEqual({
      theme: 'blue',
      largeText: false,
    });
  });
  it('journals who changed what (old and new values only)', async () => {
    await put('admin', { theme: 'green', largeText: true });
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, entity: 'appearance' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor).toContain('appr-admin');
    expect(rows[0]!.details).toMatchObject({
      theme: { from: 'blue', to: 'green' },
      largeText: { from: false, to: true },
    });
  });
  it('saving the same values writes nothing: no journal row, no updatedAt bump', async () => {
    const before = await k.db.organization.findUniqueOrThrow({ where: { id: k.ids.org } });
    const r = await put('admin', { theme: 'blue', largeText: false });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ theme: 'blue', largeText: false });
    const after = await k.db.organization.findUniqueOrThrow({ where: { id: k.ids.org } });
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(await k.db.auditLog.count({ where: { entity: 'appearance' } })).toBe(0);
  });
  it('a rejected write leaves no journal row', async () => {
    await put('viewer', { theme: 'green', largeText: true });
    await put('admin', { theme: 'nope', largeText: true });
    expect(await k.db.auditLog.count({ where: { entity: 'appearance' } })).toBe(0);
  });
});

describe('look in the player state', () => {
  it('a screen gets theme and largeText, and only those, after the next poll', async () => {
    const s = await k.pairScreen('Табло');
    const read = async () => k.player('GET', '/api/player/state', { token: s.token });
    const first = playerStateSchema.parse((await read()).json());
    expect(first.look).toEqual({ theme: 'blue', largeText: false });
    await put('admin', { theme: 'contrast', largeText: true });
    const r = await read();
    expect(playerStateSchema.parse(r.json()).look).toEqual({ theme: 'contrast', largeText: true });
    expect(r.body).not.toContain(k.ids.org);
    expect(Object.keys((r.json() as { look: object }).look).sort()).toEqual(['largeText', 'theme']);
  });
  it('an unknown stored theme reaches the screen as blue', async () => {
    const s = await k.pairScreen('Табло');
    await k.db.organization.update({ where: { id: k.ids.org }, data: { theme: 'neon' } });
    const r = await k.player('GET', '/api/player/state', { token: s.token });
    expect(playerStateSchema.parse(r.json()).look.theme).toBe('blue');
  });
  it('other-org change does not affect this screen', async () => {
    const s = await k.pairScreen('Табло');
    await k.call('PUT', '/api/appearance', 'other', { theme: 'green', largeText: true });
    const r = await k.player('GET', '/api/player/state', { token: s.token });
    expect(playerStateSchema.parse(r.json()).look).toEqual({ theme: 'blue', largeText: false });
  });
});
