// P2.14 (ADR 0045): background colour or picture and footer of the board.
import { BG_DIM_MAX, BG_DIM_MIN, logoUrlOf, playerStateSchema } from '@medtablo/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { jpeg, png } from '../logo/fixtures.js';
import { makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'bbrand' });
  // Branding is the owner's (ADR 0019): 'admin' and 'other' own their organizations; 'admin2' is a plain administrator.
  await k.db.user.updateMany({
    where: { login: { in: ['bbrand-admin', 'bbrand-other'] } },
    data: { role: 'owner' },
  });
}, 600_000);
afterAll(async () => {
  await clean();
  await k.close();
});
beforeEach(async () => {
  await clean();
  await k.reset();
});
const clean = async () => {
  const where = { organizationId: { in: [k.ids.org, k.ids.other] } };
  await k.db.organizationBackground.deleteMany({ where });
  await k.db.organization.updateMany({
    where: { id: { in: [k.ids.org, k.ids.other] } },
    data: { boardBgColor: null, boardBgDim: 85, footerUk: null, footerEn: null, deletedAt: null },
  });
};

const URL = '/api/organization/board-brand';
const BG = `${URL}/background`;
const BODY = { bgColor: null, dim: 85, footerUk: '', footerEn: '' };
const solid = (w: number, h: number) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 40, b: 90 } } });
async function put(who: string | undefined, body: Buffer, type: string | null = 'image/png') {
  const cookie = who ? await k.login(who) : undefined;
  const res = await k.app.inject({
    method: 'PUT',
    url: BG,
    headers: {
      origin: ORIGIN,
      ...(cookie ? { cookie } : {}),
      ...(type ? { 'content-type': type } : {}),
    },
    payload: body,
  });
  await k.app.auditIdle();
  return res;
}
const stored = (id = k.ids.org) =>
  k.db.organizationBackground.findUnique({ where: { organizationId: id } });
const org = (id = k.ids.org) => k.db.organization.findUniqueOrThrow({ where: { id } });
const journal = () =>
  k.db.auditLog.findMany({ where: { entity: 'board-brand' }, orderBy: { createdAt: 'asc' } });

describe('PUT /api/organization/board-brand', () => {
  it('the owner saves colour, veil and both footers; every role reads them; the other client is untouched', async () => {
    const res = await k.call('PUT', URL, 'admin', {
      bgColor: '#AA00cc',
      dim: 90,
      footerUk: '  Реєстратура: каб. 12 ',
      footerEn: 'Reception: room 12',
    });
    expect(res.statusCode).toBe(200);
    const saved = {
      bgColor: '#aa00cc',
      image: null,
      dim: 90,
      footerUk: 'Реєстратура: каб. 12',
      footerEn: 'Reception: room 12',
    };
    expect(res.json()).toEqual(saved);
    for (const who of ['admin', 'admin2', 'editor', 'viewer']) {
      expect((await k.call('GET', URL, who)).json(), who).toEqual(saved);
    }
    expect(await org(k.ids.other)).toMatchObject({ boardBgColor: null, footerUk: null });
    expect(await journal()).toHaveLength(1);
  });

  it('the same values again write no journal row; empty footers become null', async () => {
    await k.call('PUT', URL, 'admin', { ...BODY, footerUk: 'A' });
    await k.call('PUT', URL, 'admin', { ...BODY, footerUk: 'A' });
    expect(await journal()).toHaveLength(1);
    await k.call('PUT', URL, 'admin', BODY);
    expect(await org()).toMatchObject({ footerUk: null, footerEn: null });
  });

  it('only the owner writes: administrator, editor, viewer 403, anonymous 401', async () => {
    for (const who of ['admin2', 'editor', 'viewer']) {
      expect((await k.call('PUT', URL, who, BODY)).statusCode, who).toBe(403);
    }
    expect((await k.call('PUT', URL, undefined, BODY)).statusCode).toBe(401);
    expect((await k.call('GET', URL, undefined)).statusCode).toBe(401);
    expect(await journal()).toEqual([]);
  });

  it.each([
    {},
    { ...BODY, bgColor: 'red' },
    { ...BODY, bgColor: '#fff' },
    { ...BODY, bgColor: 'url(javascript:1)' },
    { ...BODY, dim: BG_DIM_MIN - 1 },
    { ...BODY, dim: BG_DIM_MAX + 1 },
    { ...BODY, dim: '85' },
    { ...BODY, footerUk: 'a'.repeat(121) },
    { ...BODY, footerEn: 'a'.repeat(121) },
    { ...BODY, footerUk: '<img src=x onerror=alert(1)>' },
    { ...BODY, footerUk: 'https://evil.example/' },
    { ...BODY, footerEn: 'javascript:alert(1)' },
    { ...BODY, footerUk: 'пишіть на a@b.ua' },
    { ...BODY, footerUk: 'тел. 044 123 45 67' },
    { ...BODY, footerEn: 'call 044-123-45-67' },
    { ...BODY, footerUk: 'див. clinic.com.ua' },
    { ...BODY, footerEn: 'see WWW.clinic.org' },
    { ...BODY, footerEn: 'see ｈｔｔｐｓ：//x' },
    { ...BODY, footerEn: 'a‮b' },
    { ...BODY, slug: 'mine' },
  ])('400 for %j', async (body) => {
    expect((await k.call('PUT', URL, 'admin', body)).statusCode).toBe(400);
    expect(await journal()).toEqual([]);
  });

  it('a long Ukrainian footer of exactly 120 letters fits and is stored as plain text, never as markup', async () => {
    const text = 'Я'.repeat(120);
    expect((await k.call('PUT', URL, 'admin', { ...BODY, footerUk: text })).statusCode).toBe(200);
    expect((await org()).footerUk).toBe(text);
  });

  it('the journal keeps lengths and the mode, never the footer text', async () => {
    await k.call('PUT', URL, 'admin', {
      ...BODY,
      bgColor: '#112233',
      footerUk: 'Секретний напис',
      footerEn: 'Hi',
    });
    const rows = await journal();
    const text = JSON.stringify(rows.map((r) => r.details));
    expect(text).not.toContain('Секретний');
    expect(rows[0]!.details).toMatchObject({
      mode: { from: 'none', to: 'color' },
      footerUkLength: { from: 0, to: 15 },
      footerEnLength: { from: 0, to: 2 },
    });
  });

  it('parallel colour and picture writes leave exactly one of the two', async () => {
    const file = await solid(64, 40).png().toBuffer();
    await Promise.all([
      k.call('PUT', URL, 'admin', { ...BODY, bgColor: '#112233' }),
      put('admin', file),
      k.call('PUT', URL, 'admin', { ...BODY, bgColor: '#445566' }),
      put('admin', await solid(65, 40).png().toBuffer()),
    ]);
    const hasImage = (await stored()) !== null;
    const hasColor = (await org()).boardBgColor !== null;
    expect(hasImage !== hasColor).toBe(true);
  });

  it('a colour removes the picture (a colour OR a picture)', async () => {
    await put('admin', await solid(64, 40).png().toBuffer());
    expect(await stored()).not.toBeNull();
    const r = await k.call('PUT', URL, 'admin', { ...BODY, bgColor: '#112233' });
    expect(r.json()).toMatchObject({ bgColor: '#112233', image: null });
    expect(await stored()).toBeNull();
  });
});

describe('PUT /api/organization/board-brand/background', () => {
  it('stores a re-encoded WebP within the limits, whatever Content-Type the client claims', async () => {
    const r = await put('admin', await solid(3000, 1800).jpeg().toBuffer(), 'text/plain');
    expect(r.statusCode).toBe(200);
    const row = (await stored())!;
    expect(row.mime).toBe('image/webp');
    expect(Math.max(row.width, row.height)).toBe(1920);
    expect(row.bytes).toBeLessThanOrEqual(512 * 1024);
    expect(row.bytes).toBe(row.data.length);
    const body = r.json() as { image: { url: string }; bgColor: string | null };
    expect(body.image.url).toBe(logoUrlOf(row.sha256, row.token));
    expect(body.bgColor).toBeNull();
    expect((await k.call('GET', URL, 'viewer')).json()).toEqual(body);
  });

  it('a picture removes the colour', async () => {
    await k.call('PUT', URL, 'admin', { ...BODY, bgColor: '#112233' });
    await put('admin', png(50, 30));
    expect((await org()).boardBgColor).toBeNull();
    expect(await stored()).not.toBeNull();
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
    ['empty', Buffer.alloc(0), 400],
  ])('refuses %s even when it claims image/png, and stores nothing', async (_n, body, status) => {
    const r = await put('admin', body, 'image/png');
    expect(r.statusCode).toBe(status);
    expect((r.json() as { error: { message: string } }).error.message).toMatch(/[а-яіїєґ]/i);
    expect(await stored()).toBeNull();
    expect(await journal()).toHaveLength(0);
  });

  it('a polyglot (a picture followed by a script) is cleaned: the script never reaches the database', async () => {
    const script = Buffer.from('<script>alert(document.cookie)</script>');
    const real = await solid(40, 40).png().toBuffer();
    expect((await put('admin', Buffer.concat([real, script]), 'image/svg+xml')).statusCode).toBe(
      200,
    );
    expect(Buffer.from((await stored())!.data).includes(script)).toBe(false);
    expect(
      Buffer.from((await stored())!.data)
        .subarray(0, 4)
        .toString(),
    ).toBe('RIFF');
    const j = await solid(40, 40).jpeg().toBuffer();
    expect((await put('admin', Buffer.concat([j, script]), 'image/jpeg')).statusCode).toBe(200);
    expect(Buffer.from((await stored())!.data).includes(script)).toBe(false);
  });

  it('refuses a body over 1 MiB with 413 and keeps the previous picture', async () => {
    await put('admin', png(50, 30));
    const before = (await stored())!.sha256;
    const r = await put('admin', Buffer.alloc(1024 * 1024 + 1, 1));
    expect(r.statusCode).toBe(413);
    expect((await stored())!.sha256).toBe(before);
  });

  it('refuses a picture with huge declared dimensions (a decompression bomb) before decoding', async () => {
    const r = await put('admin', jpeg(9000, 20));
    expect([400, 413]).toContain(r.statusCode);
    expect(await stored()).toBeNull();
  });

  it('only the owner: administrator, editor, viewer 403, anonymous 401, nothing stored', async () => {
    for (const who of ['admin2', 'editor', 'viewer']) {
      expect((await put(who, png(20, 20))).statusCode, who).toBe(403);
    }
    expect((await put(undefined, png(20, 20))).statusCode).toBe(401);
    expect(await stored()).toBeNull();
  });

  it('a cross-origin write is refused', async () => {
    const cookie = await k.login('admin');
    const r = await k.app.inject({
      method: 'PUT',
      url: BG,
      headers: { origin: 'https://evil.example', cookie, 'content-type': 'image/png' },
      payload: png(20, 20),
    });
    expect(r.statusCode).toBe(403);
    expect(await stored()).toBeNull();
  });

  it('the same picture again is a no-op; a new one has a new address; the journal has facts, not bytes', async () => {
    const file = await solid(80, 50).png().toBuffer();
    await put('admin', file);
    const first = (await stored())!;
    await put('admin', file);
    expect((await stored())!.token).toBe(first.token);
    await put('admin', await solid(81, 50).png().toBuffer());
    expect((await stored())!.token).not.toBe(first.token);
    const rows = await journal();
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows.map((r) => r.details))).not.toContain('RIFF');
  });

  it('is rate limited per user', async () => {
    let last = 0;
    for (let i = 0; i < 12; i++)
      last = (
        await put(
          'admin',
          await solid(20 + i, 20)
            .png()
            .toBuffer(),
        )
      ).statusCode;
    expect(last).toBe(429);
  });
});

describe('DELETE /api/organization/board-brand/background', () => {
  it('the owner removes the picture; others are refused; deleting nothing is silent', async () => {
    await put('admin', png(50, 30));
    for (const who of ['admin2', 'editor', 'viewer']) {
      expect((await k.call('DELETE', BG, who)).statusCode, who).toBe(403);
    }
    expect((await k.call('DELETE', BG, undefined)).statusCode).toBe(401);
    expect(await stored()).not.toBeNull();
    const r = await k.call('DELETE', BG, 'admin');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ image: null });
    expect(await stored()).toBeNull();
    const rows = (await journal()).length;
    expect((await k.call('DELETE', BG, 'admin')).statusCode).toBe(200);
    expect(await journal()).toHaveLength(rows);
  });

  it('another client cannot delete or replace this one picture', async () => {
    await put('admin', png(50, 30));
    await put('other', png(30, 30));
    await k.call('DELETE', BG, 'other');
    expect(await stored(k.ids.other)).toBeNull();
    expect(await stored(k.ids.org)).toMatchObject({ width: 50 });
  });
});

describe('the picture is served by the content-addressed image route', () => {
  it('with a fixed type and hardening headers; 304 on a matching ETag; gone after delete', async () => {
    await put('admin', await solid(64, 32).png().toBuffer(), 'text/html');
    const row = (await stored())!;
    const url = logoUrlOf(row.sha256, row.token);
    const r = await k.player('GET', url);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/webp');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(String(r.headers['content-security-policy'])).toContain('sandbox');
    expect(r.rawPayload.equals(Buffer.from(row.data))).toBe(true);
    const again = await k.player('GET', url, {
      headers: { 'if-none-match': `"${row.sha256}-${row.token}"` },
    });
    expect(again.statusCode).toBe(304);
    // The right token with another hash is no address.
    expect((await k.player('GET', logoUrlOf('0'.repeat(64), row.token))).statusCode).toBe(404);
    await k.call('DELETE', BG, 'admin');
    expect((await k.player('GET', url)).statusCode).toBe(404);
  });

  it('a deleted client gives its picture to nobody', async () => {
    await put('admin', png(40, 20));
    const row = (await stored())!;
    await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: new Date() } });
    expect((await k.player('GET', logoUrlOf(row.sha256, row.token))).statusCode).toBe(404);
  });
});

describe('the board state', () => {
  const state = async (token: string) =>
    playerStateSchema.parse(
      (await k.player('GET', '/api/player/state', { token, bumpFirst: true })).json(),
    );

  it('carries only what is set, and only of its own client', async () => {
    const floor = await k.floor(1);
    const s = await k.pairScreen('A', floor);
    expect((await state(s.token)).organization.board).toBeUndefined();
    await k.call('PUT', URL, 'admin', {
      ...BODY,
      bgColor: '#112233',
      footerUk: 'Привіт',
      footerEn: 'Hello',
    });
    await k.call('PUT', URL, 'other', { ...BODY, footerUk: 'Чужий' });
    expect((await state(s.token)).organization.board).toEqual({
      bgColor: '#112233',
      footer: { uk: 'Привіт', en: 'Hello' },
    });
    await put('admin', png(50, 30));
    const board = (await state(s.token)).organization.board!;
    expect(board.bgColor).toBeUndefined();
    expect(board.bgUrl).toBe(logoUrlOf((await stored())!.sha256, (await stored())!.token));
    expect(board.dim).toBe(85);
    await put('other', png(30, 30));
    expect(JSON.stringify(await state(s.token))).not.toContain((await stored(k.ids.other))!.token);
  });

  it('an English-only footer also stands for the Ukrainian fallback', async () => {
    const s = await k.pairScreen('A', await k.floor(1));
    await k.call('PUT', URL, 'admin', { ...BODY, footerEn: 'Hello' });
    expect((await state(s.token)).organization.board?.footer).toEqual({ uk: 'Hello', en: 'Hello' });
  });
});
