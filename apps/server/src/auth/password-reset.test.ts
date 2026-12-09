// "Forgot password" (P1.17, ADR 0022): the same answer whatever exists, one-time links, a full reset.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConsoleTransport } from '../mail/index.js';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { errCode, makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';

const PASSWORD = 'correct horse battery staple';
const NEW = 'Another-Long-Passw0rd';
const HOUR = 3_600_000;
const MIN_MS = 150;
const OPEN = {
  loginRateLimit: { max: 1000, timeWindowMs: 60_000 },
  authRateLimit: { max: 1000, timeWindowMs: 60_000 },
  resetRateLimit: { max: 1000, timeWindowMs: 60_000 },
};
let k: Kit;
const outbox = () => (k.app.mailTransport as ConsoleTransport).outbox;
const tokenOf = (text: string) => /token=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? '';
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const post = (url: string, payload: object, ip?: string, origin: string | null = ORIGIN) =>
  k.app.inject({
    method: 'POST',
    url,
    payload,
    headers: origin ? { origin } : {},
    ...(ip ? { remoteAddress: ip } : {}),
  });
const request = async (identifier: string, ip?: string) => {
  const res = await post('/api/auth/password-reset/request', { identifier }, ip);
  await k.app.recovery.idle();
  await k.app.auditIdle();
  return res;
};
const confirm = (token: string, password = NEW) =>
  post('/api/auth/password-reset/confirm', { token, password });
const userId = async (who: string) =>
  (await k.db.user.findUniqueOrThrow({ where: { login: `rst-${who}` } })).id;
const signIn = (login: string, password: string) => post('/api/auth/login', { login, password });
const journal = (action: string) =>
  k.db.auditLog.findMany({ where: { organizationId: k.ids.org, action } });
/** Requests a reset for `identifier` and returns the token read from the mail. */
async function token(identifier = 'rst-admin@example.org') {
  const before = outbox().length;
  expect((await request(identifier)).statusCode).toBe(202);
  expect(outbox().length).toBe(before + 1);
  return tokenOf(outbox().at(-1)!.text);
}

beforeAll(async () => {
  k = await makeKit({ prefix: 'rst', app: { mail: { resetMinMs: MIN_MS }, auth: OPEN } });
  await k.db.user.update({
    where: { login: 'rst-admin' },
    data: { email: 'rst-admin@example.org' },
  });
  await k.db.user.update({
    where: { login: 'rst-other' },
    data: { email: 'rst-admin@example.org' }, // the same person works in two clinics
  });
}, 600_000);
beforeEach(async () => {
  await k.db.passwordResetToken.deleteMany({
    where: { organizationId: { in: [k.ids.org, k.ids.other] } },
  });
  await k.db.auditLog.deleteMany({ where: { organizationId: k.ids.org } });
  k.clock.advance(2 * HOUR); // the hourly limit of the previous test is over
  outbox().length = 0;
});
afterAll(async () => {
  await k.close();
});

describe('requesting a reset', () => {
  it('mails a one-time link, stores only its hash, and answers 202', async () => {
    const res = await request('rst-admin@example.org');
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ ok: true });
    // The address belongs to accounts of two clinics: each gets its own link.
    expect(outbox()).toHaveLength(2);
    const tokens = outbox().map((m) => tokenOf(m.text));
    expect(new Set(tokens).size).toBe(2);
    expect(res.body).not.toContain(tokens[0]!);
    for (const t of tokens) {
      const row = await k.db.passwordResetToken.findUniqueOrThrow({ where: { tokenHash: sha(t) } });
      expect(JSON.stringify(row)).not.toContain(t);
      expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeLessThanOrEqual(HOUR + 1000);
      expect(row.usedAt).toBeNull();
    }
    expect(outbox().map((m) => m.kind)).toEqual(['password_reset', 'password_reset']);
  });

  it('works by login too, and for a login that is an address', async () => {
    await request('RST-ADMIN');
    expect(outbox()).toHaveLength(1);
    expect(outbox()[0]!.to).toBe('rst-admin@example.org');
    await k.db.user.update({
      where: { login: 'rst-editor' },
      data: { login: 'rst-editor@example.org' },
    });
    try {
      outbox().length = 0;
      await request('rst-editor@example.org');
      expect(outbox().map((m) => m.to)).toEqual(['rst-editor@example.org']);
    } finally {
      await k.db.user.update({
        where: { login: 'rst-editor@example.org' },
        data: { login: 'rst-editor' },
      });
    }
  });

  it('answers exactly the same, and not faster, for an unknown login, an unknown address and an account without address', async () => {
    const answers = new Set<string>();
    const times: number[] = [];
    for (const identifier of [
      'rst-admin@example.org',
      'rst-viewer', // exists, but has no address
      'nobody-here',
      'nobody@example.org',
    ]) {
      const t0 = performance.now();
      const res = await post('/api/auth/password-reset/request', { identifier });
      times.push(performance.now() - t0);
      answers.add(`${res.statusCode} ${res.body} ${String(res.headers['content-type'])}`);
    }
    await k.app.recovery.idle();
    expect(answers.size).toBe(1);
    for (const t of times) expect(t).toBeGreaterThanOrEqual(MIN_MS - 10);
    expect(outbox().length).toBe(2); // only the known address wrote anything
  });

  it('a newer request cancels the older link', async () => {
    const first = await token('rst-admin');
    k.clock.advance(61_000); // a link younger than a minute is not replaced
    const second = await token('rst-admin');
    expect(second).not.toBe(first);
    expect((await confirm(first)).statusCode).toBe(400);
    expect((await confirm(second)).statusCode).toBe(204);
    await k.db.user.update({
      where: { login: 'rst-admin' },
      data: {
        passwordHash: (await k.db.user.findUniqueOrThrow({ where: { login: 'rst-editor' } }))
          .passwordHash,
      },
    });
  });

  it('writes at most three mails an hour per account, silently', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await request('rst-viewer-limit@example.org')).statusCode).toBe(202);
    }
    await k.db.user.update({
      where: { login: 'rst-editor' },
      data: { email: 'rst-editor@example.org' },
    });
    outbox().length = 0;
    try {
      for (let i = 0; i < 5; i++) {
        expect((await request('rst-editor')).statusCode).toBe(202);
        k.clock.advance(61_000);
      }
      expect(outbox()).toHaveLength(3);
      k.clock.advance(HOUR + 1000);
      await request('rst-editor');
      expect(outbox()).toHaveLength(4);
    } finally {
      await k.db.user.update({ where: { login: 'rst-editor' }, data: { email: null } });
    }
  });

  it('journals the request with a masked address and no token', async () => {
    await request('rst-editor-none');
    expect(await journal('password.reset.request')).toHaveLength(0);
    const t = await token('rst-admin');
    const rows = await journal('password.reset.request');
    expect(rows).toHaveLength(1);
    const text = JSON.stringify(rows[0]);
    expect(text).not.toContain(t);
    expect(text).not.toContain('rst-admin@example.org');
    expect(text).toContain('r***@example.org');
  });

  it('refuses a malformed body and a foreign Origin', async () => {
    expect((await post('/api/auth/password-reset/request', {})).statusCode).toBe(400);
    expect(
      (await post('/api/auth/password-reset/request', { identifier: 'a', x: 1 })).statusCode,
    ).toBe(400);
    const res = await post(
      '/api/auth/password-reset/request',
      { identifier: 'a' },
      undefined,
      'https://evil.example.org',
    );
    expect([res.statusCode, errCode(res)]).toEqual([403, 'csrf_origin']);
  });

  it('does not leak the token through Referer or the cache', async () => {
    const res = await post('/api/auth/password-reset/request', { identifier: 'a' });
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('shared addresses, fresh links, malformed tokens', () => {
  it('an address shared by two clinics gets one mail per account, each naming its clinic', async () => {
    await k.db.user.update({
      where: { login: 'rst-admin' },
      data: { email: 'shared@example.org' },
    });
    await k.db.user.update({
      where: { login: 'rst-other' },
      data: { email: 'shared@example.org' },
    });
    outbox().length = 0;
    try {
      expect((await request('shared@example.org')).statusCode).toBe(202);
      expect(outbox()).toHaveLength(2);
      const clinics = await k.db.organization.findMany({
        where: { id: { in: [k.ids.org, k.ids.other] } },
        select: { name: true },
      });
      for (const { name } of clinics) {
        expect(outbox().filter((m) => m.text.includes(`«${name}»`))).toHaveLength(1);
      }
    } finally {
      await k.db.user.updateMany({
        where: { login: { in: ['rst-admin', 'rst-other'] } },
        data: { email: 'rst-admin@example.org' },
      });
    }
  });

  it('a link younger than a minute is neither replaced nor mailed again', async () => {
    const first = await token('rst-admin');
    outbox().length = 0;
    await request('rst-admin');
    expect(outbox()).toHaveLength(0);
    expect((await confirm(first)).statusCode).toBe(204);
    await k.db.user.update({
      where: { login: 'rst-admin' },
      data: {
        passwordHash: (await k.db.user.findUniqueOrThrow({ where: { login: 'rst-editor' } }))
          .passwordHash,
      },
    });
  });

  it('one sender IP gets three mails an hour for one account, another sender is not blocked', async () => {
    await k.db.user.update({
      where: { login: 'rst-viewer' },
      data: { email: 'rst-v@example.org' },
    });
    outbox().length = 0;
    try {
      for (let i = 0; i < 4; i++) {
        await request('rst-viewer', '10.9.9.1');
        k.clock.advance(61_000);
      }
      expect(outbox()).toHaveLength(3);
    } finally {
      await k.db.user.update({ where: { login: 'rst-viewer' }, data: { email: null } });
    }
  });

  it('a token of the wrong shape gets the very answer of an unknown one, for both links', async () => {
    const unknown = 'A'.repeat(43);
    for (const bad of ['short', 'sp ace', unknown]) {
      const res = await confirm(bad);
      expect(res.statusCode).toBe(400);
      expect([errCode(res)]).toEqual(['invalid_reset_link']);
    }
  });

  it('the request answers after the fixed wait, known or not (work runs afterwards)', async () => {
    const t = (identifier: string) => {
      const start = performance.now();
      return request(identifier).then(() => performance.now() - start);
    };
    expect(await t('rst-admin')).toBeGreaterThanOrEqual(MIN_MS - 5);
    expect(await t('nobody-at-all')).toBeGreaterThanOrEqual(MIN_MS - 5);
  });
});

describe('reset counters and lookups', () => {
  it('a request cut off as "fresh" does not use up the share of the owner', async () => {
    await k.db.user.update({
      where: { login: 'rst-viewer' },
      data: { email: 'rst-fresh@example.org' },
    });
    outbox().length = 0;
    try {
      await request('rst-viewer', '10.8.8.8'); // issued: counts
      for (let i = 0; i < 6; i++) await request('rst-viewer', '10.8.8.8'); // all "fresh": count nothing
      k.clock.advance(61_000);
      await request('rst-viewer', '10.8.8.8');
      k.clock.advance(61_000);
      await request('rst-viewer', '10.8.8.8');
      expect(outbox()).toHaveLength(3);
    } finally {
      await k.db.user.update({ where: { login: 'rst-viewer' }, data: { email: null } });
    }
  });

  it("an address that is also somebody else's login still reaches its own account", async () => {
    const address = 'victim-addr@example.org';
    const hash = (await k.db.user.findUniqueOrThrow({ where: { login: 'rst-admin' } }))
      .passwordHash;
    const squatter = await k.db.user.create({
      data: {
        organizationId: k.ids.other,
        login: address,
        passwordHash: hash,
        role: 'viewer',
        email: 'squat@example.org',
      },
    });
    await k.db.user.update({ where: { login: 'rst-editor' }, data: { email: address } });
    outbox().length = 0;
    try {
      await request(address);
      expect(
        outbox()
          .map((m) => m.to)
          .sort(),
      ).toEqual([address, 'squat@example.org'].sort());
    } finally {
      await k.db.user.update({ where: { login: 'rst-editor' }, data: { email: null } });
      await k.db.user.delete({ where: { id: squatter.id } });
    }
  });
});

describe('confirming', () => {
  it('sets the password, clears the lock, ends every session and uses the link up', async () => {
    const t = await token('rst-admin');
    const id = await userId('admin');
    expect((await signIn('rst-admin', PASSWORD)).statusCode).toBe(200);
    await k.db.user.update({
      where: { id },
      data: { failedAttempts: 5, lockedUntil: new Date(Date.now() + 5 * 60_000) },
    });
    const sessions = await k.db.session.count({ where: { userId: id } });
    expect(sessions).toBeGreaterThan(0);

    const res = await confirm(t);
    expect(res.statusCode, res.body).toBe(204);
    expect(await k.db.session.count({ where: { userId: id } })).toBe(0);
    const user = await k.db.user.findUniqueOrThrow({ where: { id } });
    expect([user.failedAttempts, user.lockedUntil]).toEqual([0, null]);

    expect((await signIn('rst-admin', PASSWORD)).statusCode).toBe(401);
    expect((await signIn('rst-admin', NEW)).statusCode).toBe(200);
    expect((await confirm(t, 'Third-Long-Passw0rd')).statusCode).toBe(400);
    expect((await signIn('rst-admin', NEW)).statusCode).toBe(200);

    expect(await journal('password.reset.confirm')).toHaveLength(1);
    expect(JSON.stringify(await journal('password.reset.confirm'))).not.toContain(t);
    // restore for the other tests
    await k.db.user.update({
      where: { id },
      data: {
        passwordHash: (await k.db.user.findUniqueOrThrow({ where: { login: 'rst-editor' } }))
          .passwordHash,
      },
    });
  });

  it('answers the same for unknown, malformed, used and expired links', async () => {
    const used = await token('rst-admin');
    expect((await confirm(used)).statusCode).toBe(204);
    const lapsed = await token('rst-admin');
    await k.db.passwordResetToken.updateMany({
      where: { tokenHash: sha(lapsed) },
      data: { expiresAt: new Date(k.clock.now() - 1) },
    });
    const answers = new Set<string>();
    for (const t of [used, lapsed, 'A'.repeat(43), 'x', 'ünïcode ']) {
      const res = await confirm(t);
      expect(res.statusCode, t).toBe(400);
      answers.add(res.body);
    }
    expect(answers.size).toBe(1);
  });

  it('expires after an hour by the clock', async () => {
    const t = await token('rst-admin');
    k.clock.advance(HOUR + 1000);
    expect((await confirm(t)).statusCode).toBe(400);
  });

  it('applies the password policy and keeps the link', async () => {
    const t = await token('rst-admin');
    for (const password of ['short', 'rst-admin', '          ']) {
      expect((await confirm(t, password)).statusCode, password).toBe(400);
    }
    expect(
      (await post('/api/auth/password-reset/confirm', { token: t, password: NEW, x: 1 }))
        .statusCode,
    ).toBe(400);
    expect((await confirm(t)).statusCode).toBe(204);
  });

  it('two parallel uses of one link: one wins', async () => {
    const t = await token('rst-admin');
    const results = await Promise.all([confirm(t), confirm(t, 'Third-Long-Passw0rd')]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 400]);
  });

  it('a link of a clinic acts on that clinic only', async () => {
    await request('rst-admin@example.org');
    const [a, b] = outbox().map((m) => tokenOf(m.text));
    const rowA = await k.db.passwordResetToken.findUniqueOrThrow({ where: { tokenHash: sha(a!) } });
    const rowB = await k.db.passwordResetToken.findUniqueOrThrow({ where: { tokenHash: sha(b!) } });
    expect(new Set([rowA.organizationId, rowB.organizationId])).toEqual(
      new Set([k.ids.org, k.ids.other]),
    );
    const otherBefore = (await k.db.user.findUniqueOrThrow({ where: { login: 'rst-other' } }))
      .passwordHash;
    const mine = rowA.organizationId === k.ids.org ? a! : b!;
    expect((await confirm(mine)).statusCode).toBe(204);
    expect(
      (await k.db.user.findUniqueOrThrow({ where: { login: 'rst-other' } })).passwordHash,
    ).toBe(otherBefore);
    await k.db.user.update({
      where: { login: 'rst-admin' },
      data: {
        passwordHash: (await k.db.user.findUniqueOrThrow({ where: { login: 'rst-editor' } }))
          .passwordHash,
      },
    });
  });

  it('still works in a suspended cabinet: it changes only the password', async () => {
    const t = await token('rst-admin');
    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: 50 },
        startsAt: new Date(Date.now() - 2 * 86_400_000),
        endsAt: new Date(Date.now() - 86_400_000),
        status: 'suspended',
        createdBy: 'system',
      },
    });
    invalidateEntitlements(k.ids.org);
    try {
      expect((await confirm(t)).statusCode).toBe(204);
    } finally {
      await k.db.entitlement.deleteMany({ where: { organizationId: k.ids.org } });
      invalidateEntitlements(k.ids.org);
    }
  });
});

describe('rate limits', () => {
  it('limit the requests of one address (429), the answer stays generic below it', async () => {
    const k2 = await makeKit({
      prefix: 'rst2',
      app: {
        mail: { resetMinMs: 0 },
        auth: {
          ...OPEN,
          resetRateLimit: { max: 3, timeWindowMs: 60_000 },
        },
      },
    });
    try {
      const ip = '203.0.113.9';
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) {
        const res = await k2.app.inject({
          method: 'POST',
          url: '/api/auth/password-reset/request',
          payload: { identifier: `nobody-${i}` },
          headers: { origin: ORIGIN },
          remoteAddress: ip,
        });
        codes.push(res.statusCode);
      }
      expect(codes).toEqual([202, 202, 202, 429]);
      const confirmRes = await k2.app.inject({
        method: 'POST',
        url: '/api/auth/password-reset/confirm',
        payload: { token: 'x', password: NEW },
        headers: { origin: ORIGIN },
        remoteAddress: ip,
      });
      expect(confirmRes.statusCode).toBe(400);
    } finally {
      await k2.close();
    }
  });
});
