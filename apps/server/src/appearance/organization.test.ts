import { playerStateSchema } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'orgp' });
}, 600_000);
beforeEach(async () => {
  await k.db.organization.update({
    where: { id: k.ids.org },
    data: { name: 'Клініка А', subtitle: 'Розклад' },
  });
  await k.db.organization.update({
    where: { id: k.ids.other },
    data: { name: 'Клініка Б', subtitle: '' },
  });
  await k.reset();
});
afterAll(async () => {
  await k.close();
});

const put = (who: string | undefined, payload: unknown) =>
  k.call('PUT', '/api/organization', who, payload);
// Only the rows of this suite: other files write the same entity into the shared database.
const audit = () =>
  k.db.auditLog.findMany({
    where: { entity: 'organization', organizationId: { in: [k.ids.org, k.ids.other] } },
  });

describe('GET /api/organization', () => {
  it('needs a session; every role reads name and subtitle, uncached', async () => {
    expect((await k.call('GET', '/api/organization')).statusCode).toBe(401);
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', '/api/organization', who);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.json()).toEqual({ name: 'Клініка А', subtitle: 'Розклад' });
    }
  });
});

describe('PUT /api/organization', () => {
  it('admin saves trimmed values, the next GET returns them', async () => {
    const r = await put('admin', { name: '  Нова поліклініка ', subtitle: ' Прийом  ' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ name: 'Нова поліклініка', subtitle: 'Прийом' });
    expect((await k.call('GET', '/api/organization', 'viewer')).json()).toEqual({
      name: 'Нова поліклініка',
      subtitle: 'Прийом',
    });
  });
  it('editor, viewer and anonymous cannot write', async () => {
    const body = { name: 'X', subtitle: '' };
    expect((await put('editor', body)).statusCode).toBe(403);
    expect((await put('viewer', body)).statusCode).toBe(403);
    expect((await put(undefined, body)).statusCode).toBe(401);
    expect((await k.call('GET', '/api/organization', 'admin')).json()).toEqual({
      name: 'Клініка А',
      subtitle: 'Розклад',
    });
    expect(await audit()).toHaveLength(0);
  });
  it('rejects invalid bodies with 400 and writes nothing', async () => {
    for (const bad of [
      {},
      { name: '', subtitle: '' },
      { name: '   ', subtitle: 'x' },
      { name: 'a' },
      { name: 'a'.repeat(121), subtitle: '' },
      { name: 'a', subtitle: 'b'.repeat(121) },
      { name: 'a‮b', subtitle: '' },
      { name: 'a', subtitle: '', logoUrl: 'https://evil.example/x.png' },
      { name: 'a', subtitle: '', organizationId: k.ids.other },
    ]) {
      expect((await put('admin', bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect(await audit()).toHaveLength(0);
    const org = await k.db.organization.findUniqueOrThrow({ where: { id: k.ids.org } });
    expect([org.name, org.subtitle, org.logoUrl]).toEqual(['Клініка А', 'Розклад', null]);
  });
  it('writes only the own organization', async () => {
    await put('admin', { name: 'Нове', subtitle: 'Під' });
    const other = await k.db.organization.findUniqueOrThrow({ where: { id: k.ids.other } });
    expect([other.name, other.subtitle]).toEqual(['Клініка Б', '']);
    expect((await k.call('GET', '/api/organization', 'other')).json()).toEqual({
      name: 'Клініка Б',
      subtitle: '',
    });
  });
  it('journals who changed what, only the changed fields (old and new values)', async () => {
    await put('admin', { name: 'Нове', subtitle: 'Розклад' });
    const rows = await audit();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.organizationId).toBe(k.ids.org);
    expect(rows[0]!.actor).toContain('orgp-admin');
    expect(rows[0]!.details).toMatchObject({ name: { from: 'Клініка А', to: 'Нове' } });
    expect(rows[0]!.details).not.toHaveProperty('subtitle');
  });
  it('saving the same values (also after trim) writes nothing: no journal row, no updatedAt bump', async () => {
    const before = await k.db.organization.findUniqueOrThrow({ where: { id: k.ids.org } });
    const r = await put('admin', { name: ' Клініка А ', subtitle: 'Розклад' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ name: 'Клініка А', subtitle: 'Розклад' });
    const after = await k.db.organization.findUniqueOrThrow({ where: { id: k.ids.org } });
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(await audit()).toHaveLength(0);
  });
  it('does not touch theme, logo or translations', async () => {
    await k.db.organization.update({
      where: { id: k.ids.org },
      data: { theme: 'green', largeText: true },
    });
    await put('admin', { name: 'Нове', subtitle: '' });
    const o = await k.db.organization.findUniqueOrThrow({ where: { id: k.ids.org } });
    expect([o.theme, o.largeText, o.logoUrl]).toEqual(['green', true, null]);
  });
});

describe('name in the player state', () => {
  it('a screen gets the new name and subtitle after the next poll; other org is unaffected', async () => {
    const s = await k.pairScreen('Табло');
    const read = async () =>
      playerStateSchema.parse(
        (await k.player('GET', '/api/player/state', { token: s.token })).json(),
      );
    expect((await read()).organization).toMatchObject({ name: 'Клініка А', subtitle: 'Розклад' });
    await put('admin', { name: 'Лікарня', subtitle: '' });
    await put('other', { name: 'Чужа', subtitle: 'x' });
    expect((await read()).organization).toMatchObject({ name: 'Лікарня', subtitle: '' });
  });
});
