// СА-17: branding fields of the own organization, the public lookup of the branded sign-in page and
// the sign-in restricted to that organization (ADR 0018, ADR 0019).
import { logoUrlOf } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { png } from '../logo/fixtures.js';
import { errCode, makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';

const PASSWORD = 'correct horse battery staple';
const URL = '/api/organization/branding';
const SLUG = 'branding-clinic';
let k: Kit;
let uuid = '';
let otherUuid = '';

beforeAll(async () => {
  k = await makeKit({
    prefix: 'brand',
    app: { branding: { minAnswerMs: 0, clinicMinFailureMs: 0, perMinute: 30 } },
  });
  await k.db.user.update({ where: { login: 'brand-admin2' }, data: { role: 'owner' } });
  await k.login('admin2');
  uuid = (await k.db.organization.findUniqueOrThrow({ where: { id: k.ids.org } })).uuid;
  otherUuid = (await k.db.organization.findUniqueOrThrow({ where: { id: k.ids.other } })).uuid;
}, 600_000);
afterAll(async () => {
  await k.db.organizationLogo.deleteMany({ where: { organizationId: k.ids.org } });
  await k.close();
});
beforeEach(async () => {
  await k.reset();
  await k.db.organization.update({
    where: { id: k.ids.org },
    data: { displayName: null, brandColor: null, slug: SLUG, deletedAt: null },
  });
  await k.db.organizationLogo.deleteMany({ where: { organizationId: k.ids.org } });
  await k.db.user.updateMany({
    where: { organizationId: { in: [k.ids.org, k.ids.other] } },
    data: { failedAttempts: 0, lockedUntil: null },
  });
});

const row = (id = k.ids.org) => k.db.organization.findUniqueOrThrow({ where: { id } });
const journal = () => k.db.auditLog.findMany({ where: { entity: 'branding' } });

describe('GET/PUT /api/organization/branding', () => {
  it('the owner saves a trimmed name and a lower-case colour; every role reads them', async () => {
    const res = await k.call('PUT', URL, 'admin2', {
      displayName: '  Клініка «Надія» ',
      brandColor: '#AA00cc',
    });
    expect(res.statusCode).toBe(200);
    const saved = { displayName: 'Клініка «Надія»', brandColor: '#aa00cc' };
    expect(res.json()).toEqual(saved);
    for (const who of ['admin', 'editor', 'viewer', 'admin2']) {
      expect((await k.call('GET', URL, who)).json()).toEqual(saved);
    }
    expect(await row(k.ids.other)).toMatchObject({ displayName: null, brandColor: null });
    expect(await journal()).toHaveLength(1);
  });

  it('empty values clear the fields; the same values again write no journal row', async () => {
    await k.call('PUT', URL, 'admin2', { displayName: 'A', brandColor: '#000000' });
    const cleared = await k.call('PUT', URL, 'admin2', { displayName: '', brandColor: null });
    expect(cleared.json()).toEqual({ displayName: null, brandColor: null });
    await k.call('PUT', URL, 'admin2', { displayName: null, brandColor: null });
    expect(await journal()).toHaveLength(2);
  });

  it('only the owner writes: administrator, editor, viewer 403, anonymous 401', async () => {
    const body = { displayName: 'X', brandColor: null };
    for (const who of ['admin', 'editor', 'viewer', 'other']) {
      expect((await k.call('PUT', URL, who, body)).statusCode, who).toBe(403);
    }
    expect((await k.call('PUT', URL, undefined, body)).statusCode).toBe(401);
    expect((await row()).displayName).toBeNull();
  });

  it.each([
    {},
    { displayName: 'a' },
    { displayName: 'a'.repeat(121), brandColor: null },
    { displayName: 'a‮b', brandColor: null },
    { displayName: null, brandColor: 'red' },
    { displayName: null, brandColor: '#fff' },
    { displayName: null, brandColor: '#12345g' },
    { displayName: null, brandColor: null, slug: 'mine' },
  ])('400 for %j', async (body) => {
    expect((await k.call('PUT', URL, 'admin2', body)).statusCode).toBe(400);
    expect(await journal()).toEqual([]);
  });
});

describe('GET /api/public/branding/:key', () => {
  const get = (key: string, ip = '203.0.113.5') =>
    k.app.inject({ method: 'GET', url: `/api/public/branding/${key}`, remoteAddress: ip });
  const NOTHING = { name: null, logoUrl: null, color: null, footer: null };

  it('answers by uuid (any case) and by slug with name, logo and colour only', async () => {
    await k.db.organization.update({
      where: { id: k.ids.org },
      data: { displayName: 'Надія', brandColor: '#112233' },
    });
    const sha256 = 'a'.repeat(64);
    const token = 'b'.repeat(32);
    const data = png(10, 10);
    await k.db.organizationLogo.create({
      data: {
        organizationId: k.ids.org,
        mime: 'image/png',
        data: new Uint8Array(data),
        width: 10,
        height: 10,
        bytes: data.length,
        sha256,
        token,
      },
    });
    for (const key of [uuid, uuid.toUpperCase(), SLUG]) {
      const res = await get(key);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        name: 'Надія',
        logoUrl: logoUrlOf(sha256, token),
        color: '#112233',
        footer: null,
      });
      expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('shows the footer text (uk, else en) and nothing else of the board brand', async () => {
    await k.db.organization.update({
      where: { id: k.ids.org },
      data: { footerEn: 'Reception', boardBgColor: '#112233' },
    });
    expect((await get(SLUG)).json()).toEqual({
      ...NOTHING,
      name: 'brand clinic',
      footer: 'Reception',
    });
    await k.db.organization.update({ where: { id: k.ids.org }, data: { footerUk: 'Реєстратура' } });
    expect((await get(SLUG)).json()).toMatchObject({ footer: 'Реєстратура' });
    await k.db.organization.update({
      where: { id: k.ids.org },
      data: { footerUk: null, footerEn: null, boardBgColor: null },
    });
  });

  it('falls back to the organization name', async () => {
    expect((await get(SLUG)).json()).toEqual({ ...NOTHING, name: 'brand clinic' });
  });

  it('unknown, malformed and deleted ones look the same', async () => {
    await k.db.organization.update({
      where: { id: k.ids.org },
      data: { deletedAt: new Date(), brandColor: '#112233' },
    });
    for (const key of [
      uuid,
      SLUG,
      '00000000-0000-4000-8000-000000000000',
      'no-such-clinic',
      'x',
      '..%2F..',
      'a'.repeat(90),
      k.ids.other, // the internal id is not an address
    ]) {
      const res = await get(key);
      expect([key, res.statusCode, res.json()]).toEqual([key, 200, NOTHING]);
    }
  });

  it('there is no list', async () => {
    expect((await get('')).json()).toEqual(NOTHING);
    const bare = await k.app.inject({ method: 'GET', url: '/api/public/branding' });
    expect(bare.statusCode).toBe(404);
  });

  it('is rate limited per address', async () => {
    k.clock.advance(120_000);
    for (let i = 0; i < 30; i += 1) expect((await get(SLUG, '198.51.100.1')).statusCode).toBe(200);
    const blocked = await get(SLUG, '198.51.100.1');
    expect(blocked.statusCode).toBe(429);
    expect(errCode(blocked)).toBe('rate_limited');
    expect((await get(SLUG, '198.51.100.2')).statusCode).toBe(200);
  });
});

describe('POST /api/auth/login with a clinic address', () => {
  const login = (who: string, password: string, clinic?: string) =>
    k.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: ORIGIN },
      payload: { login: `brand-${who}`, password, ...(clinic === undefined ? {} : { clinic }) },
    });
  const answer = (r: Awaited<ReturnType<typeof login>>) => [r.statusCode, r.json()];

  it('signs in a user of that clinic, by uuid or slug', async () => {
    for (const clinic of [uuid, uuid.toUpperCase(), SLUG]) {
      expect((await login('editor', PASSWORD, clinic)).statusCode).toBe(200);
    }
  });

  it('answers a foreign user exactly like a wrong password and an unknown login', async () => {
    const foreign = await login('other', PASSWORD, SLUG);
    expect(foreign.statusCode).toBe(401);
    expect(foreign.json()).toEqual({
      error: { code: 'invalid_credentials', message: 'Невірний логін або пароль' },
    });
    expect(foreign.headers['set-cookie']).toBeUndefined();
    expect(answer(await login('editor', 'wrong password!', SLUG))).toEqual(answer(foreign));
    expect(answer(await login('nobody', PASSWORD, SLUG))).toEqual(answer(foreign));
  });

  it('a foreign user cannot be locked out from the page of another clinic', async () => {
    for (let i = 0; i < 6; i += 1) await login('other', 'wrong password!', uuid);
    expect(await k.db.user.findUniqueOrThrow({ where: { login: 'brand-other' } })).toMatchObject({
      failedAttempts: 0,
      lockedUntil: null,
    });
    expect((await login('other', PASSWORD, otherUuid)).statusCode).toBe(200);
  });

  it('locks a foreign and an unknown login after the same number of attempts', async () => {
    const codes = async (who: string) => {
      const seen: number[] = [];
      // Failures on the general page count too, so mixing the pages tells nothing.
      for (const clinic of [undefined, undefined, undefined, undefined, SLUG, SLUG]) {
        seen.push((await login(who, 'wrong password!', clinic)).statusCode);
      }
      return seen;
    };
    const member = await codes('viewer');
    expect(await codes('other')).toEqual(member);
    expect(await codes('ghost')).toEqual(member);
  });

  it('nobody signs in through an unknown or deleted clinic', async () => {
    expect((await login('editor', PASSWORD, 'no-such-clinic')).statusCode).toBe(401);
    await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: new Date() } });
    expect((await login('editor', PASSWORD, SLUG)).statusCode).toBe(401);
  });

  it('the general sign-in is unchanged', async () => {
    expect((await login('other', PASSWORD)).statusCode).toBe(200);
    expect((await login('editor', PASSWORD)).statusCode).toBe(200);
  });

  it('400 for a clinic that is not a short string', async () => {
    expect((await login('editor', PASSWORD, 'a'.repeat(101))).statusCode).toBe(400);
  });
});
