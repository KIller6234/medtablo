import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../../tests/support/purge-platform-audit.js';
import { fakeApk } from '../../apk/fixture.js';
import { APK_MAX_RELEASES, createApkStore } from '../../apk/store.js';
import { parseRange, registerAndroidRoutes } from '../../apk/android-routes.js';
import { inRollout } from '../../apk/service.js';
import {
  PLATFORM_ORIGIN,
  errCode,
  makePlatformKit,
  type PlatformKit,
  type TestUser,
} from '../test-kit.js';

let kit: PlatformKit;
let dir: string;
let owner = '';
let ownerUser: TestUser;
let manager = '';
let orgId = '';
const token = `st_${randomBytes(32).toString('base64url')}`;
const CODES = [910001, 910002, 910003, 910004, 910005, 910006, 910007];
const CLEAN = {
  OR: [{ versionCode: { in: CODES } }, { versionCode: { gte: 920_000, lt: 920_100 } }],
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'apk-routes-'));
  kit = await makePlatformKit({ prefix: 'apk', env: { APK_STORAGE_DIR: dir } });
  ownerUser = await kit.user('owner', 'owner');
  owner = await kit.session(ownerUser);
  manager = await kit.session(await kit.user('manager', 'manager'));
  orgId = (await kit.db.organization.create({ data: { name: 'apk test clinic' } })).id;
  await kit.db.screen.create({
    data: {
      organizationId: orgId,
      name: 'tv',
      tokenHash: createHash('sha256').update(token).digest('hex'),
    },
  });
  await kit.db.apkRelease.deleteMany({ where: CLEAN });
});

// ADR 0038: publishing, changing and revoking need a fresh authenticator code.
beforeEach(() => kit.stepUp(ownerUser, owner));

afterAll(async () => {
  await kit.db.apkRelease.deleteMany({ where: CLEAN });
  await kit.db.screen.deleteMany({ where: { organizationId: orgId } });
  await purgeAuditLog(kit.db, [orgId]);
  await kit.db.$executeRawUnsafe('ALTER TABLE "AuditLog" DISABLE TRIGGER USER');
  await kit.db.auditLog.deleteMany({ where: { entity: 'apk_release' } });
  await kit.db.$executeRawUnsafe('ALTER TABLE "AuditLog" ENABLE TRIGGER USER');
  await kit.db.organization.deleteMany({ where: { id: orgId } });
  await kit.close();
  await rm(dir, { recursive: true, force: true });
});

const metaHeader = (code: number, extra: Record<string, unknown> = {}) =>
  Buffer.from(
    JSON.stringify({ versionName: `1.${code}`, versionCode: code, reason: 'release', ...extra }),
  ).toString('base64url');

const send = (cookie: string | undefined, meta: string | undefined, body: Buffer | object) =>
  kit.app.inject({
    method: 'POST',
    url: '/api/platform/apk/releases',
    payload: body,
    headers: {
      origin: PLATFORM_ORIGIN,
      ...(Buffer.isBuffer(body) ? { 'content-type': 'application/octet-stream' } : {}),
      ...(meta ? { 'x-apk-meta': meta } : {}),
      ...(cookie ? { cookie } : {}),
    },
  });

const upload = (
  cookie: string | undefined,
  code: number,
  body: Buffer = fakeApk({ seed: String(code), versionCode: code }),
  extra: Record<string, unknown> = {},
) => send(cookie, metaHeader(code, extra), body);

const asScreen = (url: string, headers: Record<string, string> = {}, auth: string | null = token) =>
  kit.app.inject({
    method: 'GET',
    url,
    headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...headers },
  });

describe('upload', () => {
  it('stores the file, computes sha256 and size itself, writes the journal without content', async () => {
    const apk = fakeApk({ seed: 'a', versionCode: CODES[0]! });
    const res = await upload(owner, CODES[0]!, apk, { mandatory: true });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      sha256: string;
      sizeBytes: number;
      mandatory: boolean;
      id: string;
    };
    expect(body.sha256).toBe(createHash('sha256').update(apk).digest('hex'));
    expect(body.sizeBytes).toBe(apk.length);
    expect(body.mandatory).toBe(true);
    const files = await readdir(dir);
    expect(files.filter((f) => f.endsWith('.apk'))).toHaveLength(1);
    expect(files.some((f) => f.endsWith('.part'))).toBe(false);
    const audit = await kit.db.auditLog.findFirst({
      where: { action: 'apk.upload', entityId: body.id },
    });
    expect(JSON.stringify(audit)).not.toContain('AndroidManifest');
    expect(audit?.reason).toBe('release');
  });

  it('refuses the same versionCode with 409 and leaves no extra file', async () => {
    const before = (await readdir(dir)).length;
    const res = await upload(owner, CODES[0]!, fakeApk({ seed: 'b', versionCode: CODES[0]! }));
    expect(res.statusCode).toBe(409);
    expect(errCode(res)).toBe('apk_version_exists');
    expect((await readdir(dir)).length).toBe(before);
  });

  it('refuses a non-APK file and a zip without a manifest (content spoofing)', async () => {
    const text = await upload(owner, CODES[1]!, Buffer.from('<?php echo 1; ?> not an apk'));
    expect(text.statusCode).toBe(400);
    expect(errCode(text)).toBe('apk_invalid');
    const zip = await upload(owner, CODES[1]!, fakeApk({ entries: { 'readme.txt': 'x' } }));
    expect(zip.statusCode).toBe(400);
    expect((await readdir(dir)).some((f) => f.endsWith('.part'))).toBe(false);
  });

  it('refuses a bad version, an empty body, a missing reason and a missing or broken header', async () => {
    const body = fakeApk({ versionCode: 5 });
    expect((await upload(owner, 5, body, { versionName: '../../etc' })).statusCode).toBe(400);
    expect((await upload(owner, 5, body, { reason: '' })).statusCode).toBe(400);
    expect((await upload(owner, 5, body, { rolloutPercent: 101 })).statusCode).toBe(400);
    expect((await upload(owner, 5, body, { surprise: 1 })).statusCode).toBe(400);
    expect((await send(owner, undefined, body)).statusCode).toBe(400);
    expect((await send(owner, 'not base64 json!', body)).statusCode).toBe(400);
    expect((await upload(owner, CODES[1]!, Buffer.alloc(0))).statusCode).toBe(400);
  });

  it('the metadata is not accepted from the query string any more', async () => {
    const res = await kit.app.inject({
      method: 'POST',
      url: `/api/platform/apk/releases?versionName=1&versionCode=${CODES[1]}&reason=x`,
      payload: fakeApk({ versionCode: CODES[1]! }),
      headers: {
        origin: PLATFORM_ORIGIN,
        'content-type': 'application/octet-stream',
        cookie: owner,
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it('refuses another application and a versionCode that differs from the file', async () => {
    const other = await upload(
      owner,
      CODES[1]!,
      fakeApk({ packageName: 'com.evil.app', versionCode: CODES[1]! }),
    );
    expect(other.statusCode).toBe(400);
    expect(JSON.stringify(other.json())).toContain('wrong_package');
    const mismatch = await upload(owner, CODES[1]!, fakeApk({ versionCode: CODES[1]! + 1 }));
    expect(mismatch.statusCode).toBe(400);
    expect(JSON.stringify(mismatch.json())).toContain('version_mismatch');
    expect((await readdir(dir)).some((f) => f.endsWith('.part'))).toBe(false);
  });

  it('accepts a deflated manifest', async () => {
    const res = await upload(
      owner,
      CODES[5]!,
      fakeApk({ deflate: true, versionCode: CODES[5]!, seed: 'z' }),
      { rolloutPercent: 0 },
    );
    expect(res.statusCode).toBe(201);
  });

  it('only the owner may upload; no session is 401', async () => {
    expect((await upload(manager, CODES[2]!)).statusCode).toBe(403);
    expect((await upload(undefined, CODES[2]!)).statusCode).toBe(401);
  });

  it('refuses a JSON body on the upload route', async () => {
    const res = await kit.app.inject({
      method: 'POST',
      url: '/api/platform/apk/releases',
      payload: { a: 1 },
      headers: { origin: PLATFORM_ORIGIN, cookie: owner, 'x-apk-meta': metaHeader(CODES[2]!) },
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
  });
});

describe('list, patch, revoke', () => {
  it('the manager reads but cannot change', async () => {
    const list = await kit.app.inject({
      method: 'GET',
      url: '/api/platform/apk/releases',
      headers: { cookie: manager },
    });
    expect(list.statusCode).toBe(200);
    const items = list.json() as { items: { id: string; versionCode: number }[]; canEdit: boolean };
    expect(items.canEdit).toBe(false);
    const id = items.items.find((i) => i.versionCode === CODES[0])!.id;
    const res = await kit.app.inject({
      method: 'POST',
      url: `/api/platform/apk/releases/${id}/revoke`,
      payload: { reason: 'x' },
      headers: { origin: PLATFORM_ORIGIN, cookie: manager },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('screen API', () => {
  let id2 = '';
  it('needs the screen token', async () => {
    expect((await asScreen('/api/android/update?versionCode=1', {}, null)).statusCode).toBe(401);
    const bad = `st_${randomBytes(32).toString('base64url')}`;
    expect((await asScreen('/api/android/update?versionCode=1', {}, bad)).statusCode).toBe(401);
  });

  it('offers only the fields the app needs, no cache', async () => {
    const res = await asScreen('/api/android/update?versionCode=1');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      ['available', 'mandatory', 'sha256', 'sizeBytes', 'url', 'versionCode', 'versionName'].sort(),
    );
    expect(body.available).toBe(true);
    expect(body.versionCode).toBe(CODES[0]);
    expect(body.mandatory).toBe(true);
  });

  it('says available:false when the app is current, and rejects a bad versionCode', async () => {
    const res = await asScreen(`/api/android/update?versionCode=${CODES[0]}`);
    expect(res.json()).toEqual({ available: false });
    expect((await asScreen('/api/android/update?versionCode=abc')).statusCode).toBe(400);
    expect((await asScreen('/api/android/update')).statusCode).toBe(400);
  });

  it('downloads the file with Range support and the right headers', async () => {
    const meta = (await asScreen('/api/android/update?versionCode=1')).json() as {
      url: string;
      sha256: string;
      sizeBytes: number;
    };
    const full = await asScreen(meta.url);
    expect(full.statusCode).toBe(200);
    expect(full.headers['content-type']).toBe('application/vnd.android.package-archive');
    expect(full.headers['cache-control']).toBe('no-store');
    expect(String(full.headers['content-disposition'])).toMatch(
      /^attachment; filename="medtablo-[\w.+-]+\.apk"$/,
    );
    expect(createHash('sha256').update(full.rawPayload).digest('hex')).toBe(meta.sha256);
    const part = await asScreen(meta.url, { range: 'bytes=0-9' });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 0-9/${meta.sizeBytes}`);
    expect(part.rawPayload.length).toBe(10);
    expect((await asScreen(meta.url, { range: `bytes=${meta.sizeBytes + 5}-` })).statusCode).toBe(
      416,
    );
    expect((await asScreen(meta.url, {}, null)).statusCode).toBe(401);
  });

  it('respects rollout percent: 0 offers nothing', async () => {
    const res = await upload(owner, CODES[3]!, fakeApk({ seed: 'r', versionCode: CODES[3]! }), {
      rolloutPercent: 0,
    });
    expect(res.statusCode).toBe(201);
    id2 = (res.json() as { id: string }).id;
    const upd = (await asScreen(`/api/android/update?versionCode=${CODES[0]}`)).json();
    expect(upd).toEqual({ available: false });
  });

  it('a revoked release is neither offered nor downloadable; unknown id is 404', async () => {
    const patch = await kit.app.inject({
      method: 'PATCH',
      url: `/api/platform/apk/releases/${id2}`,
      payload: { rolloutPercent: 100, reason: 'go' },
      headers: { origin: PLATFORM_ORIGIN, cookie: owner },
    });
    expect(patch.statusCode).toBe(200);
    const offered = (await asScreen(`/api/android/update?versionCode=${CODES[0]}`)).json() as {
      versionCode: number;
      url: string;
    };
    expect(offered.versionCode).toBe(CODES[3]);
    const rev = await kit.app.inject({
      method: 'POST',
      url: `/api/platform/apk/releases/${id2}/revoke`,
      payload: { reason: 'broken build' },
      headers: { origin: PLATFORM_ORIGIN, cookie: owner },
    });
    expect(rev.statusCode).toBe(200);
    expect((await asScreen(offered.url)).statusCode).toBe(404);
    expect((await asScreen('/api/android/apk/nope')).statusCode).toBe(404);
    expect(
      (
        (await asScreen(`/api/android/update?versionCode=${CODES[0]}`)).json() as {
          available: boolean;
        }
      ).available,
    ).toBe(false);
    const again = await kit.app.inject({
      method: 'PATCH',
      url: `/api/platform/apk/releases/${id2}`,
      payload: { mandatory: true, reason: 'x' },
      headers: { origin: PLATFORM_ORIGIN, cookie: owner },
    });
    expect(again.statusCode).toBe(409);
    const audit = await kit.db.auditLog.findFirst({
      where: { action: 'apk.revoke', entityId: id2 },
    });
    expect(audit).not.toBeNull();
  });

  it('does not offer a release whose file is gone, and serves nothing outside the rollout', async () => {
    // An own screen: the download limit of the shared one is used up by the tests above.
    const own = `st_${randomBytes(32).toString('base64url')}`;
    await kit.db.screen.create({
      data: {
        organizationId: orgId,
        name: 'tv2',
        tokenHash: createHash('sha256').update(own).digest('hex'),
      },
    });
    const asOwn = (url: string) => asScreen(url, {}, own);
    const up = await upload(owner, CODES[4]!, undefined, { rolloutPercent: 100 });
    expect(up.statusCode).toBe(201);
    const { id } = up.json() as { id: string };
    const offered = (await asOwn(`/api/android/update?versionCode=${CODES[0]}`)).json() as {
      available: boolean;
      versionCode: number;
    };
    expect(offered.versionCode).toBe(CODES[4]);
    const row = await kit.db.apkRelease.findUniqueOrThrow({ where: { id } });
    await rm(join(dir, row.fileKey));
    expect((await asOwn(`/api/android/update?versionCode=${CODES[0]}`)).json()).toEqual({
      available: false,
    });
    expect((await asOwn(`/api/android/apk/${id}`)).statusCode).toBe(404);
    // Out of the rollout: the offer disappears and so does the download (the file is back first).
    await writeFile(join(dir, row.fileKey), 'x'.repeat(row.sizeBytes));
    await kit.db.apkRelease.update({ where: { id }, data: { rolloutPercent: 0 } });
    expect((await asOwn(`/api/android/apk/${id}`)).statusCode).toBe(404);
    await kit.db.apkRelease.update({ where: { id }, data: { revokedAt: new Date() } });
  });

  it('a platform session cookie does not work on the screen routes', async () => {
    const res = await kit.app.inject({
      method: 'GET',
      url: '/api/android/update?versionCode=1',
      headers: { cookie: owner },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('quota and busy', () => {
  it('refuses a new release once the number of releases is at the limit', async () => {
    const have = await kit.db.apkRelease.count();
    const filler = Array.from({ length: Math.max(0, APK_MAX_RELEASES - have) }, (_, i) => ({
      versionName: `f${i}`,
      versionCode: 920_000 + i,
      sha256: 'b'.repeat(64),
      sizeBytes: 10,
      fileKey: `filler${i}.apk`,
    }));
    await kit.db.apkRelease.createMany({ data: filler });
    try {
      const res = await upload(owner, CODES[6]!);
      expect(res.statusCode).toBe(409);
      expect(errCode(res)).toBe('apk_quota');
    } finally {
      await kit.db.apkRelease.deleteMany({
        where: { versionCode: { gte: 920_000, lt: 920_100 } },
      });
    }
  });
});

describe('download slots', () => {
  it('frees the slot of a client that hangs up while the server waits for the database', async () => {
    const own = `st_${randomBytes(32).toString('base64url')}`;
    await kit.db.screen.create({
      data: {
        organizationId: orgId,
        name: 'tv-slots',
        tokenHash: createHash('sha256').update(own).digest('hex'),
      },
    });
    const up = await upload(owner, CODES[6]!, undefined, { rolloutPercent: 100 });
    expect(up.statusCode).toBe(201);
    const { id } = up.json() as { id: string };
    let delayMs = 300;
    const slowDb = new Proxy(kit.db, {
      get(target, prop, receiver) {
        if (prop !== 'apkRelease') return Reflect.get(target, prop, receiver) as unknown;
        return new Proxy(target.apkRelease, {
          get(model, key, recv) {
            const value = Reflect.get(model, key, recv) as unknown;
            if (key !== 'findUnique' || typeof value !== 'function') return value;
            return async (...args: unknown[]) => {
              await new Promise((r) => setTimeout(r, delayMs));
              return (value as (...a: unknown[]) => unknown).apply(model, args);
            };
          },
        });
      },
    });
    const app = Fastify();
    registerAndroidRoutes(app, {
      db: slowDb,
      store: createApkStore(dir),
      clock: Date.now,
      clientIp: () => '10.9.9.9',
      limits: { updatePerMin: 100, downloadPerMin: 100, ipPerMin: 1000, concurrentDownloads: 4 },
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as { port: number };
    const get = (abortAfterMs?: number) =>
      new Promise<number>((resolve) => {
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port,
            path: `/api/android/apk/${id}`,
            headers: { authorization: `Bearer ${own}` },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          },
        );
        req.on('error', () => resolve(0));
        req.end();
        if (abortAfterMs !== undefined) setTimeout(() => req.destroy(), abortAfterMs);
      });
    try {
      // The database answers late: all four callers are gone by then.
      await Promise.all([get(60), get(60), get(60), get(60)]);
      await new Promise((r) => setTimeout(r, 700));
      delayMs = 0;
      expect(await get()).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('helpers', () => {
  it('parseRange', () => {
    expect(parseRange(undefined, 100)).toBeNull();
    expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=5-500', 100)).toEqual({ start: 5, end: 99 });
    expect(parseRange('bytes=100-', 100)).toBe('bad');
    expect(parseRange('bytes=9-1', 100)).toBe('bad');
    expect(parseRange('items=0-1', 100)).toBe('bad');
    expect(parseRange('bytes=0-1,5-6', 100)).toBe('bad');
    expect(parseRange('bytes=0-0', 100)).toEqual({ start: 0, end: 0 });
    expect(parseRange('bytes=99-99', 100)).toEqual({ start: 99, end: 99 });
    expect(parseRange('bytes=-500', 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange('bytes=-0', 100)).toBe('bad');
    expect(parseRange('bytes=-', 100)).toBe('bad');
    expect(parseRange('bytes=a-b', 100)).toBe('bad');
  });

  it('rollout is stable and monotonic', () => {
    const r = { versionCode: 7, rolloutPercent: 30 };
    expect(inRollout('screen-1', r)).toBe(inRollout('screen-1', r));
    for (let i = 0; i < 50; i += 1) {
      if (inRollout(`s${i}`, { versionCode: 7, rolloutPercent: 30 })) {
        expect(inRollout(`s${i}`, { versionCode: 7, rolloutPercent: 60 })).toBe(true);
      }
    }
    expect(inRollout('x', { versionCode: 7, rolloutPercent: 100 })).toBe(true);
    expect(inRollout('x', { versionCode: 7, rolloutPercent: 0 })).toBe(false);
  });
});
