// СА-17: the superadmin edits the branding of a client, with a reason and a journal row.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { png } from '../../logo/fixtures.js';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';
import { errCode, PLATFORM_ORIGIN } from '../test-kit.js';

let kit: ClientsKit;
beforeAll(async () => {
  kit = await makeClientsKit('pbrand');
}, 600_000);
afterAll(async () => {
  await kit.k.db.organizationLogo.deleteMany({
    where: { organizationId: { in: kit.created } },
  });
  await kit.close();
});

const rows = (organizationId: string) =>
  kit.k.db.auditLog.findMany({
    where: { organizationId, entity: 'branding' },
    orderBy: { createdAt: 'asc' },
  });
const send = (who: 'owner' | 'manager', url: string, payload: object) =>
  kit.k.app.inject({
    method: 'PUT',
    url: `/api/platform${url}`,
    headers: { origin: PLATFORM_ORIGIN, cookie: cookies[who]! },
    payload,
  });
const cookies: Record<string, string> = {};
beforeAll(async () => {
  for (const role of ['owner', 'manager'] as const) {
    cookies[role] = await kit.k.session(await kit.k.user(`logo-${role}`, role));
  }
}, 60_000);

describe('platform branding', () => {
  it('a manager reads and changes the name and the colour with a reason', async () => {
    const id = await kit.client();
    const version = kit.k.app.changes.versions.get(id);
    const empty = { displayName: null, brandColor: null, logo: null };
    expect((await kit.as('manager')('GET', `/clients/${id}/branding`)).json()).toEqual(empty);
    const res = await kit.as('manager')('PATCH', `/clients/${id}/branding`, {
      displayName: 'Надія',
      brandColor: '#ABCDEF',
      reason: 'client asked',
    });
    expect(res.statusCode).toBe(200);
    // The boards refetch: the header is painted with the colour.
    expect(kit.k.app.changes.versions.get(id)).toBeGreaterThan(version);
    expect((await kit.as('owner')('GET', `/clients/${id}/branding`)).json()).toEqual({
      ...empty,
      displayName: 'Надія',
      brandColor: '#abcdef',
    });
    expect(await rows(id)).toMatchObject([
      {
        actorType: 'platform',
        action: 'branding.update',
        reason: 'client asked',
        before: { displayName: null, brandColor: null },
        after: { displayName: 'Надія', brandColor: '#abcdef' },
      },
    ]);
  });

  it('uploads and removes the logo; the bytes are checked like in the cabinet', async () => {
    const id = await kit.client();
    const url = `/clients/${id}/logo`;
    const reason = 'new logo';
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
    const bad = await send('owner', url, { data: svg, reason });
    expect([bad.statusCode, errCode(bad)]).toEqual([415, 'logo_unsupported_type']);
    expect(await rows(id)).toEqual([]);

    const version = kit.k.app.changes.versions.get(id);
    const ok = await send('manager', url, {
      data: png(40, 20).toString('base64'),
      reason,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      logo: { mime: expect.stringMatching(/^image\/(png|webp)$/), width: 40, height: 20 },
    });
    // The boards refetch although the write did not go through the tenant client.
    expect(kit.k.app.changes.versions.get(id)).toBeGreaterThan(version);
    const served = await kit.k.app.inject({
      method: 'GET',
      url: (ok.json() as { logo: { url: string } }).logo.url,
    });
    expect(served.statusCode).toBe(200);

    const gone = await send('owner', url, { data: null, reason });
    expect(gone.json()).toEqual({ logo: null });
    expect((await rows(id)).map((r) => r.action)).toEqual([
      'branding.logo_update',
      'branding.logo_delete',
    ]);
    // Removing a logo that is not there changes and journals nothing.
    await send('owner', url, { data: null, reason });
    expect(await rows(id)).toHaveLength(2);
  });

  it('400 without a reason, 404 for an unknown or deleted client, 413 for a huge file', async () => {
    const id = await kit.client();
    const patch = (clientId: string, body: object) =>
      kit.as('owner')('PATCH', `/clients/${clientId}/branding`, body);
    const body = { displayName: null, brandColor: null };
    expect((await patch(id, body)).statusCode).toBe(400);
    expect((await send('owner', `/clients/${id}/logo`, { data: null })).statusCode).toBe(400);
    expect((await patch('nope', { ...body, reason: 'r' })).statusCode).toBe(404);
    const huge = Buffer.concat([png(4, 4), Buffer.alloc(1100 * 1024)]).toString('base64');
    expect(
      (await send('owner', `/clients/${id}/logo`, { data: huge, reason: 'r' })).statusCode,
    ).toBe(413);
    await kit.k.db.organization.update({ where: { id }, data: { deletedAt: new Date() } });
    expect((await patch(id, { ...body, reason: 'r' })).statusCode).toBe(404);
    expect((await kit.as('owner')('GET', `/clients/${id}/branding`)).statusCode).toBe(404);
  });
});

describe('logo upload rate limit', () => {
  it('10 per minute per platform user, the 11th is 429 with Retry-After; another user is not affected', async () => {
    const id = await kit.client();
    const burst = await kit.k.session(await kit.k.user('logo-burst', 'owner'));
    const put = (cookie: string) =>
      kit.k.app.inject({
        method: 'PUT',
        url: `/api/platform/clients/${id}/logo`,
        headers: { origin: PLATFORM_ORIGIN, cookie },
        payload: { data: null, reason: 'burst' },
      });
    for (let i = 0; i < 10; i++) expect((await put(burst)).statusCode).toBe(200);
    const limited = await put(burst);
    expect([limited.statusCode, errCode(limited)]).toEqual([429, 'rate_limited']);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect((await put(cookies.owner!)).statusCode).toBe(200);
  });
});

describe('unsafe input', () => {
  it('400 for a client id with a NUL byte, never a 500', async () => {
    const bad = encodeURIComponent(`a${String.fromCharCode(0)}`);
    const reason = 'check';
    expect((await kit.as('owner')('GET', `/clients/${bad}/branding`)).statusCode).toBe(400);
    const patch = await kit.as('owner')('PATCH', `/clients/${bad}/branding`, {
      displayName: 'A',
      brandColor: null,
      reason,
    });
    expect(patch.statusCode).toBe(400);
    expect((await send('owner', `/clients/${bad}/logo`, { data: null, reason })).statusCode).toBe(
      400,
    );
  });
});
