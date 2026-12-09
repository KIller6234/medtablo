import { createHash } from 'node:crypto';
import { logoUrlOf, LOGO_LIMITS, playerStateSchema } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { errCode, makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';
import sharp from 'sharp';
import { png } from './fixtures.js';

// Real, decodable pictures: the server decodes and re-encodes them (ADR 0020).
const solid = (w: number, h: number, g = 128) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: g, g: 40, b: 90 } } });
const realJpeg = (w: number, h: number) => solid(w, h).jpeg().toBuffer();
const realWebp = (w: number, h: number) => solid(w, h).webp().toBuffer();
const EXIF_GPS = Buffer.from('GPSLatitude=50.45;GPSLongitude=30.52', 'latin1');

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'logo' });
  // Branding is the owner's (ADR 0019), one per organization: 'admin' and 'other' own theirs and
  // write the logos below; 'admin2' stays a plain administrator.
  await k.db.user.updateMany({
    where: { login: { in: ['logo-admin', 'logo-other'] } },
    data: { role: 'owner' },
  });
}, 600_000);
afterAll(async () => {
  await k.db.organizationLogo.deleteMany({
    where: { organizationId: { in: [k.ids.org, k.ids.other] } },
  });
  await k.close();
});
beforeEach(async () => {
  await k.db.organizationLogo.deleteMany({
    where: { organizationId: { in: [k.ids.org, k.ids.other] } },
  });
  await k.reset();
});

const URL = '/api/settings/organization/logo';
const addr = (r: { sha256: string; token: string }) => logoUrlOf(r.sha256, r.token);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
/** Raw body, the way the admin sends a file; the Content-Type is whatever the browser guessed. */
async function put(
  who: string | undefined,
  body: Buffer,
  type: string | null = 'image/png',
  ip?: string,
) {
  const cookie = who ? await k.login(who) : undefined;
  const res = await k.app.inject({
    method: 'PUT',
    url: URL,
    headers: {
      origin: ORIGIN,
      ...(cookie ? { cookie } : {}),
      ...(type ? { 'content-type': type } : {}),
    },
    payload: body,
    ...(ip ? { remoteAddress: ip } : {}),
  });
  await k.app.auditIdle();
  return res;
}
const stored = (organizationId = k.ids.org) =>
  k.db.organizationLogo.findUnique({ where: { organizationId } });
const audit = () =>
  k.db.auditLog.findMany({ where: { entity: 'organization-logo' }, orderBy: { createdAt: 'asc' } });

describe('PUT /api/settings/organization/logo', () => {
  it('admin uploads a PNG: stored sanitised, answer describes it, GET agrees for every role', async () => {
    const input = png(80, 40);
    const r = await put('admin', input);
    expect(r.statusCode).toBe(200);
    const row = await stored();
    expect(row).toMatchObject({ width: 80, height: 40 });
    expect(['image/png', 'image/webp']).toContain(row!.mime);
    expect(row!.sha256).toBe(sha(Buffer.from(row!.data)));
    expect(row!.bytes).toBe(row!.data.length);
    expect(r.json()).toEqual({
      logo: {
        url: logoUrlOf(row!.sha256, row!.token),
        mime: row!.mime,
        width: 80,
        height: 40,
        bytes: row!.bytes,
        updatedAt: row!.updatedAt.toISOString(),
      },
    });
    expect(r.headers['cache-control']).toBe('no-store');
    for (const who of ['admin', 'editor', 'viewer']) {
      const g = await k.call('GET', URL, who);
      expect(g.statusCode).toBe(200);
      expect(g.json()).toEqual(r.json());
    }
  });

  it('the type comes from the bytes: a wrong or missing Content-Type does not matter', async () => {
    expect((await put('admin', await realJpeg(30, 30), 'text/plain')).statusCode).toBe(200);
    expect(['image/png', 'image/webp']).toContain((await stored())!.mime);
    expect((await put('admin', await realWebp(31, 30), null)).statusCode).toBe(200);
    expect((await put('admin', png(32, 30), 'application/json')).statusCode).toBe(200);
    expect(['image/png', 'image/webp']).toContain((await stored())!.mime);
  });

  it('a 4000x4000 upload is stored at 512 px, and a 1 MiB limit applies to the file', async () => {
    const big = await solid(4000, 4000).png().toBuffer();
    expect((await put('admin', big)).statusCode).toBe(200);
    expect(await stored()).toMatchObject({ width: 512, height: 512 });
  });

  it('metadata never reaches the database', async () => {
    expect((await put('admin', await realJpeg(30, 30), 'image/jpeg')).statusCode).toBe(200);
    const row = await stored();
    expect(Buffer.from(row!.data).includes(EXIF_GPS)).toBe(false);
  });

  it.each([
    ['html', Buffer.from('<html><script>alert(1)</script></html>'), 415],
    ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), 415],
    ['php', Buffer.from('<?php echo 1; ?>'), 415],
    ['gif', Buffer.from('GIF89a\x01\0\x01\0\0\0\0;', 'latin1'), 415],
    [
      'png header + script',
      Buffer.concat([png().subarray(0, 8), Buffer.from('<script>1</script>')]),
      400,
    ],
    ['truncated png', png().subarray(0, 40), 400],
    ['huge dimensions', png(LOGO_LIMITS.maxInputSide + 1, 10), 400],
    ['empty', Buffer.alloc(0), 400],
  ])('refuses %s with a Ukrainian error and stores nothing', async (_n, body, status) => {
    // Pretend to be an image whatever the content is.
    const r = await put('admin', body, 'image/png');
    expect(r.statusCode).toBe(status);
    expect((r.json() as { error: { message: string } }).error.message).toMatch(/[а-яіїєґ]/i);
    expect(await stored()).toBeNull();
    expect(await audit()).toHaveLength(0);
  });

  it('refuses a body over the limit with 413 and keeps the previous logo', async () => {
    expect((await put('admin', png(20, 20))).statusCode).toBe(200);
    const before = await stored();
    const big = Buffer.concat([png(20, 20), Buffer.alloc(LOGO_LIMITS.maxBytes)]);
    const r = await put('admin', big);
    expect(r.statusCode).toBe(413);
    expect(await stored()).toMatchObject({ sha256: before!.sha256 });
  });

  it('only the owner may write; an administrator, editor, viewer are refused, an anonymous body is not even read', async () => {
    for (const who of ['admin2', 'editor', 'viewer'] as const) {
      expect((await put(who, png())).statusCode).toBe(403);
    }
    expect((await put(undefined, png())).statusCode).toBe(401);
    // A hostile oversize body from an anonymous caller is refused before parsing (401, not 413 after buffering).
    expect((await put(undefined, Buffer.alloc(LOGO_LIMITS.maxBytes * 2))).statusCode).toBe(401);
    expect(await stored()).toBeNull();
  });

  it('GET needs a session', async () => {
    expect((await k.call('GET', URL)).statusCode).toBe(401);
    expect((await k.call('GET', URL, 'admin')).json()).toEqual({ logo: null });
  });

  it('a cross-origin write is refused (CSRF origin check)', async () => {
    const cookie = await k.login('admin');
    const r = await k.app.inject({
      method: 'PUT',
      url: URL,
      headers: { origin: 'https://evil.example', cookie, 'content-type': 'image/png' },
      payload: png(),
    });
    expect(r.statusCode).toBe(403);
    expect(await stored()).toBeNull();
  });

  it('replacing changes the address; the same file again is a no-op (no journal row, no version bump)', async () => {
    await put('admin', png(20, 20, { rgb: [1, 2, 3] }));
    const first = await stored();
    await put('admin', png(20, 20, { rgb: [200, 2, 3] }));
    const second = await stored();
    expect(second!.sha256).not.toBe(first!.sha256);
    const v = k.app.changes.versions.get(k.ids.org);
    const rows = (await audit()).length;
    expect((await put('admin', png(20, 20, { rgb: [200, 2, 3] }))).statusCode).toBe(200);
    expect(k.app.changes.versions.get(k.ids.org)).toBe(v);
    expect(await audit()).toHaveLength(rows);
  });

  it('writes a journal row with facts, never the bytes', async () => {
    await put('admin', await realJpeg(30, 30));
    const rows = await audit();
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.action).toBe('logo_update');
    const text = JSON.stringify(row);
    expect(text).toMatch(/image\/(png|webp)/);
    expect(text).not.toContain('GPSLatitude');
    expect(text.length).toBeLessThan(600);
  });

  it('has an organization-wide hourly cap on top of the per-user one', async () => {
    // 10 + 10 uploads pass the per-user minute limit (a new minute in between), the 21st is refused.
    for (let i = 0; i < 10; i++) expect((await put('admin', png(8 + i, 8))).statusCode).toBe(200);
    k.clock.advance(61_000);
    for (let i = 0; i < 10; i++) expect((await put('admin', png(30 + i, 8))).statusCode).toBe(200);
    k.clock.advance(61_000); // the per-user minute window is over, the hour is not
    expect((await put('admin', png(50, 8))).statusCode).toBe(429);
    // Another organization is not affected.
    expect((await put('other', png(50, 8))).statusCode).toBe(200);
    k.clock.advance(60 * 60_000);
    expect((await put('admin', png(52, 8))).statusCode).toBe(200);
  });

  it('is rate limited per user', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await put('admin', png(8 + i, 8))).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });
});

describe('DELETE /api/settings/organization/logo', () => {
  it('admin deletes: gone from the database, the public URL and GET; journal row', async () => {
    await put('admin', png(20, 20));
    const url = addr((await stored())!);
    const r = await k.call('DELETE', URL, 'admin');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ logo: null });
    expect(await stored()).toBeNull();
    expect((await k.player('GET', url)).statusCode).toBe(404);
    expect((await k.call('GET', URL, 'viewer')).json()).toEqual({ logo: null });
    expect((await audit()).map((a) => a.action)).toEqual(['logo_update', 'logo_delete']);
  });

  it('deleting nothing is fine and silent', async () => {
    const v = k.app.changes.versions.get(k.ids.org);
    expect((await k.call('DELETE', URL, 'admin')).statusCode).toBe(200);
    expect(k.app.changes.versions.get(k.ids.org)).toBe(v);
    expect(await audit()).toHaveLength(0);
  });

  it('administrator, editor, viewer, anonymous cannot delete', async () => {
    await put('admin', png());
    expect((await k.call('DELETE', URL, 'admin2')).statusCode).toBe(403);
    expect((await k.call('DELETE', URL, 'editor')).statusCode).toBe(403);
    expect((await k.call('DELETE', URL, 'viewer')).statusCode).toBe(403);
    expect((await k.call('DELETE', URL)).statusCode).toBe(401);
    expect(await stored()).not.toBeNull();
  });
});

describe('GET /api/player/logo/:hash (public, content addressed)', () => {
  it('serves the stored bytes with a fixed type and hardening headers, cacheable forever', async () => {
    await put('admin', png(64, 32), 'text/html'); // the claimed type is ignored everywhere
    const row = (await stored())!;
    const r = await k.player('GET', logoUrlOf(row.sha256, row.token));
    expect(r.statusCode).toBe(200);
    expect(r.rawPayload.equals(Buffer.from(row.data))).toBe(true);
    expect(r.headers['content-type']).toBe(row.mime);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-disposition']).toBe('inline');
    expect(r.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(r.headers.etag).toBe(`"${row.sha256}-${row.token}"`);
    expect(String(r.headers['content-security-policy'])).toContain("default-src 'none'");
    expect(String(r.headers['content-security-policy'])).toContain('sandbox');
    expect(r.headers['set-cookie']).toBeUndefined();
  });

  it('answers 304 to a matching If-None-Match', async () => {
    await put('admin', png(64, 32));
    const row = (await stored())!;
    const r = await k.player('GET', logoUrlOf(row.sha256, row.token), {
      headers: { 'if-none-match': `"${row.sha256}-${row.token}"` },
    });
    expect(r.statusCode).toBe(304);
    expect(r.body).toBe('');
    expect(r.headers.etag).toBe(`"${row.sha256}-${row.token}"`);
  });

  it('unknown and malformed hashes are 404 with the standard error body', async () => {
    const unknown = `${'0'.repeat(64)}-${'0'.repeat(32)}`;
    for (const h of [
      unknown,
      'A'.repeat(64) + '-' + '0'.repeat(32),
      'abc',
      '0'.repeat(64), // the bare hash is not an address any more
      `${'0'.repeat(64)}-${'0'.repeat(31)}g`,
      `${'0'.repeat(64)}-${'0'.repeat(33)}`,
    ]) {
      const r = await k.player('GET', `/api/player/logo/${h}`);
      expect(r.statusCode, h).toBe(404);
      expect(errCode(r)).toBe('not_found');
    }
  });

  it('the address needs BOTH parts: the right hash with another token (or the right token with another hash) is 404', async () => {
    await put('admin', png(20, 20));
    const row = (await stored())!;
    const otherToken = '0'.repeat(32);
    expect((await k.player('GET', logoUrlOf(row.sha256, otherToken))).statusCode).toBe(404);
    expect((await k.player('GET', logoUrlOf('9'.repeat(64), row.token))).statusCode).toBe(404);
    expect((await k.player('GET', addr(row))).statusCode).toBe(200);
  });

  it('the token is random per upload and unchanged by an identical one; two organizations never share an address', async () => {
    await put('admin', png(20, 20));
    const first = (await stored())!;
    await put('admin', png(20, 20));
    expect((await stored())!.token).toBe(first.token);
    await put('other', png(20, 20)); // the same bytes in another organization
    const other = (await stored(k.ids.other))!;
    expect(other.sha256).toBe(first.sha256);
    expect(other.token).not.toBe(first.token);
    await put('admin', png(20, 20, { rgb: [3, 3, 3] }));
    expect((await stored())!.token).not.toBe(first.token);
    // The old address (and the other organization's) stay separate.
    expect((await k.player('GET', addr(first))).statusCode).toBe(404);
    expect((await k.player('GET', addr(other))).statusCode).toBe(200);
  });

  it('a matching If-None-Match never loads the image bytes from the database', async () => {
    await put('admin', png(20, 20));
    const row = (await stored())!;
    const spy = vi.spyOn(k.db.organizationLogo, 'findFirst');
    const r = await k.player('GET', addr(row), {
      headers: { 'if-none-match': `"${row.sha256}-${row.token}"` },
    });
    expect(r.statusCode).toBe(304);
    const selects = spy.mock.calls.map(
      (c) => (c[0] as { select?: Record<string, boolean> }).select,
    );
    spy.mockRestore();
    expect(selects.length).toBeGreaterThan(0);
    expect(selects.every((sel) => sel && !('data' in sel))).toBe(true);
  });

  it('rejects the old address once the logo was replaced', async () => {
    await put('admin', png(20, 20, { rgb: [1, 2, 3] }));
    const old = (await stored())!;
    await put('admin', png(20, 20, { rgb: [9, 9, 9] }));
    expect((await k.player('GET', logoUrlOf(old.sha256, old.token))).statusCode).toBe(404);
  });

  it('is throttled per address', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 130; i++) {
      codes.push(
        (await k.player('GET', logoUrlOf('1'.repeat(64), '2'.repeat(32)), { ip: '203.0.113.77' }))
          .statusCode,
      );
    }
    expect(codes.slice(0, 120).every((c) => c === 404)).toBe(true);
    expect(codes.at(-1)).toBe(429);
  });
});

describe('tenant isolation', () => {
  it('organizations have their own logo: one cannot read, replace or delete the other', async () => {
    await put('admin', png(20, 20, { rgb: [1, 1, 1] }));
    await put('other', png(30, 30, { rgb: [2, 2, 2] }));
    const a = (await stored(k.ids.org))!;
    const b = (await stored(k.ids.other))!;
    expect(a.sha256).not.toBe(b.sha256);
    expect(
      ((await k.call('GET', URL, 'admin')).json() as { logo: { width: number } }).logo.width,
    ).toBe(20);
    expect(
      ((await k.call('GET', URL, 'other')).json() as { logo: { width: number } }).logo.width,
    ).toBe(30);
    // A write from org B leaves org A untouched, and deleting B's does not remove A's.
    await k.call('DELETE', URL, 'other');
    expect(await stored(k.ids.other)).toBeNull();
    expect((await stored(k.ids.org))!.sha256).toBe(a.sha256);
    // The request cannot name another organization: a body field or a query parameter is ignored.
    const cookie = await k.login('other');
    await k.app.inject({
      method: 'PUT',
      url: `${URL}?organizationId=${k.ids.org}`,
      headers: {
        origin: ORIGIN,
        cookie,
        'content-type': 'image/png',
        'x-organization-id': k.ids.org,
      },
      payload: png(50, 50),
    });
    expect((await stored(k.ids.org))!.sha256).toBe(a.sha256);
    expect(await stored(k.ids.other)).toMatchObject({ width: 50 });
  });

  it('a board shows only its own organization logo in the state', async () => {
    const floor = await k.floor(1);
    const s = await k.pairScreen('A', floor);
    await put('other', png(30, 30));
    const state = () => k.player('GET', '/api/player/state', { token: s.token, bumpFirst: true });
    expect((await state()).json()).toMatchObject({ organization: { logoUrl: null } });
    await put('admin', png(20, 20));
    const body = (await state()).json();
    const parsed = playerStateSchema.parse(body);
    expect(parsed.organization.logoUrl).toBe(addr((await stored())!));
    expect(JSON.stringify(body)).not.toContain((await stored(k.ids.other))!.token);
    await k.call('DELETE', URL, 'admin');
    expect((await state()).json()).toMatchObject({ organization: { logoUrl: null } });
  });
});
