// СА-12 (ADR 0048): without a master key, a wrong key, rotation, the live mail switch and the limits.
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { selfSignedCert, startFakeSmtp } from '../../mail/fake-smtp.js';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';
import { errCode } from '../test-kit.js';
import { createSecretBox } from './secret-box.js';
import { rotateSecrets } from './service.js';

const SECRET = 'rotating-Secret-value-98765';
type Item = { key: string; set: boolean; unreadable?: boolean; envSet?: boolean };
type List = { items: Item[]; secretsAvailable: boolean; mailReady: boolean };
const find = (l: List, key: string) => l.items.find((i) => i.key === key)!;
const BIG = { bulkRateLimit: { max: 1000, timeWindowMs: 60_000 } };

const wipe = (c: ClientsKit) => c.k.db.platformSetting.deleteMany();

describe('production without PLATFORM_SECRETS_KEY', () => {
  let c: ClientsKit;
  beforeAll(async () => {
    c = await makeClientsKit('pset-nokey', { settingsBox: null, platform: BIG });
    await wipe(c);
  }, 600_000);
  afterAll(async () => {
    await wipe(c);
    await c.close();
  });

  it('says so and refuses to save a secret, but saves open settings and clears secrets', async () => {
    await c.stepUp('owner');
    const list = (await c.as('owner')('GET', '/settings')).json() as List;
    expect(list.secretsAvailable).toBe(false);
    const refused = await c.as('owner')('PUT', '/settings/mail.password', {
      value: SECRET,
      reason: 'x',
    });
    expect(refused.statusCode).toBe(409);
    expect(errCode(refused)).toBe('secrets_key_missing');
    expect(refused.body).toContain('PLATFORM_SECRETS_KEY');
    expect(refused.body).not.toContain(SECRET);
    expect(await c.k.db.platformSetting.count()).toBe(0);
    const open = await c.as('owner')('PATCH', '/settings', {
      values: { 'seller.name': 'ТОВ' },
      reason: 'x',
    });
    expect(open.statusCode).toBe(200);
    const clear = await c.as('owner')('DELETE', '/settings/mail.password', { reason: 'x' });
    expect(clear.statusCode).toBe(200);
  });
});

describe('a secret that the current key does not open', () => {
  it('is shown as set but unreadable, is not used, and is replaced by saving it again', async () => {
    const oldKey = randomBytes(32);
    const c = await makeClientsKit('pset-wrong', {
      settingsBox: createSecretBox({ current: oldKey }),
      platform: BIG,
    });
    try {
      await wipe(c);
      await c.stepUp('owner');
      expect(
        (
          await c.as('owner')('PUT', '/settings/alerts.token', {
            value: 'old-key-token-0123456789',
            reason: 'x',
          })
        ).statusCode,
      ).toBe(200);
      const other = await makeClientsKit('pset-wrong2', {
        settingsBox: createSecretBox({ current: randomBytes(32) }),
        platform: BIG,
      });
      try {
        const list = (await other.as('manager')('GET', '/settings')).json() as List;
        expect(find(list, 'alerts.token')).toMatchObject({ set: true, unreadable: true });
        await other.stepUp('owner');
        const again = await other.as('owner')('PUT', '/settings/alerts.token', {
          value: 'new-key-token-0123456789',
          reason: 'введено наново',
        });
        expect(find(again.json() as List, 'alerts.token').unreadable).toBeUndefined();
      } finally {
        await other.close();
      }
    } finally {
      await wipe(c);
      await c.close();
    }
  }, 120_000);
});

describe('rotation of the master key', () => {
  let c: ClientsKit;
  const oldKey = randomBytes(32);
  const newKey = randomBytes(32);
  beforeAll(async () => {
    c = await makeClientsKit('pset-rot', {
      settingsBox: createSecretBox({ current: oldKey }),
      platform: BIG,
    });
    await wipe(c);
  }, 600_000);
  afterAll(async () => {
    await wipe(c);
    await c.close();
  });

  it('re-seals every secret with the new key and leaves open values, other secrets and updatedAt alone', async () => {
    await c.stepUp('owner');
    await c.as('owner')('PUT', '/settings/mail.password', { value: SECRET, reason: 'x' });
    await c.as('owner')('PUT', '/settings/alerts.token', {
      value: 'rot-token-0123456789',
      reason: 'x',
    });
    await c.as('owner')('PATCH', '/settings', { values: { 'seller.name': 'ТОВ' }, reason: 'x' });
    await c.k.db.platformSetting.create({
      data: {
        key: 'payment.apiKey',
        value: `s1.${'0'.repeat(8)}.${'A'.repeat(16)}.${'B'.repeat(30)}`,
        secret: true,
        updatedBy: 'lost',
      },
    });
    const before = await c.k.db.platformSetting.findMany({ orderBy: { key: 'asc' } });

    const box = createSecretBox({ current: newKey, previous: [oldKey] });
    const first = await rotateSecrets(c.k.db, box);
    expect(first).toEqual({ rotated: 2, unchanged: 0, unreadable: ['payment.apiKey'] });
    expect(await rotateSecrets(c.k.db, box)).toEqual({
      rotated: 0,
      unchanged: 2,
      unreadable: ['payment.apiKey'],
    });

    const after = await c.k.db.platformSetting.findMany({ orderBy: { key: 'asc' } });
    const was = (key: string) => before.find((r) => r.key === key)!;
    const now = (key: string) => after.find((r) => r.key === key)!;
    expect(now('mail.password').value).not.toBe(was('mail.password').value);
    expect(now('mail.password').updatedAt).toEqual(was('mail.password').updatedAt);
    expect(now('seller.name')).toEqual(was('seller.name'));
    expect(now('payment.apiKey')).toEqual(was('payment.apiKey'));
    // The new key alone opens them; the old one no longer does.
    const only = createSecretBox({ current: newKey });
    expect(only.decrypt('mail.password', now('mail.password').value)).toBe(SECRET);
    expect(
      createSecretBox({ current: oldKey }).decrypt('mail.password', now('mail.password').value),
    ).toBeNull();
  });

  it('does not overwrite a secret that changed while it was being re-sealed', async () => {
    const box = createSecretBox({ current: newKey, previous: [oldKey] });
    const stale = createSecretBox({ current: oldKey }).encrypt(
      'alerts.token',
      'stale-token-0123456789',
    );
    await c.k.db.platformSetting.update({ where: { key: 'alerts.token' }, data: { value: stale } });
    const racing = {
      ...c.k.db,
      platformSetting: {
        findMany: c.k.db.platformSetting.findMany.bind(c.k.db.platformSetting),
        // Between the read and the write somebody saves a new value.
        updateMany: async (args: Parameters<typeof c.k.db.platformSetting.updateMany>[0]) => {
          await c.k.db.platformSetting.update({
            where: { key: 'alerts.token' },
            data: { value: newKey && box.encrypt('alerts.token', 'fresh-token-0123456789') },
          });
          return c.k.db.platformSetting.updateMany(args);
        },
      },
    } as unknown as typeof c.k.db;
    const result = await rotateSecrets(racing, box);
    expect(result.rotated).toBe(0);
    const row = await c.k.db.platformSetting.findUniqueOrThrow({ where: { key: 'alerts.token' } });
    expect(box.decrypt('alerts.token', row.value)).toBe('fresh-token-0123456789');
  });
});

describe('the mail of the superadmin is used at once, and the environment is the fallback', () => {
  let c: ClientsKit;
  let env: Awaited<ReturnType<typeof startFakeSmtp>>;
  let ui: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeAll(async () => {
    env = await startFakeSmtp({ ...selfSignedCert(), startTls: false });
    ui = await startFakeSmtp({ ...selfSignedCert(), startTls: false });
    c = await makeClientsKit(
      'pset-mail',
      { platform: BIG },
      {
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(env.port),
        SMTP_FROM: 'env@example.org',
      },
    );
    await wipe(c);
  }, 600_000);
  afterEach(() => undefined);
  afterAll(async () => {
    await wipe(c);
    await c.close();
    await env.close();
    await ui.close();
  });

  const testMail = () => c.as('owner')('POST', '/settings/test-mail', {});

  it('sends the test letter through the environment, then the superadmin SMTP, then the environment again', async () => {
    await c.stepUp('owner');
    const list = (await c.as('owner')('GET', '/settings')).json() as List;
    expect(list.mailReady).toBe(true);
    expect(find(list, 'mail.host').envSet).toBe(true);
    expect(find(list, 'mail.password').envSet).toBe(false);

    const viaEnv = await testMail();
    expect(viaEnv.json()).toEqual({ delivery: 'sent' });
    expect(env.mails.at(-1)?.to).toEqual([c.k.email('owner')]);
    expect(env.mails.at(-1)?.from).toContain('env@example.org');
    expect(ui.mails).toHaveLength(0);

    const saved = await c.as('owner')('PATCH', '/settings', {
      values: {
        'mail.host': '127.0.0.1',
        'mail.port': String(ui.port),
        'mail.from': 'ui@example.org',
        'mail.user': 'ui-user',
      },
      reason: 'пошта',
    });
    expect(saved.statusCode).toBe(200);
    expect(
      (await c.as('owner')('PUT', '/settings/mail.password', { value: SECRET, reason: 'пароль' }))
        .statusCode,
    ).toBe(200);
    expect((await testMail()).json()).toEqual({ delivery: 'sent' });
    expect(ui.mails.at(-1)?.from).toContain('ui@example.org');
    expect(ui.mails.at(-1)?.auth).toEqual({ user: 'ui-user', pass: SECRET });
    expect(env.mails).toHaveLength(1);

    // No letter body, address or password in the log, and no address in the journal.
    const logs = c.k.logs.join('');
    expect(logs).not.toContain(SECRET);
    const rows = await c.k.db.auditLog.findMany({ where: { action: 'setting.test_mail' } });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(rows.map((r) => [r.before, r.after, r.details]))).not.toContain(
      c.k.email('owner'),
    );

    await c.as('owner')('PATCH', '/settings', {
      values: { 'mail.host': null },
      reason: 'назад на середовище',
    });
    expect((await testMail()).json()).toEqual({ delivery: 'sent' });
    expect(env.mails).toHaveLength(2);
  });
});

describe('a refusing mail server', () => {
  it('is not put to use and is reported by its code only', async () => {
    const c = await makeClientsKit('pset-refuse', { platform: BIG });
    try {
      await c.stepUp('owner');
      await c.as('owner')('PATCH', '/settings', {
        values: { 'mail.host': '127.0.0.1', 'mail.port': '1', 'mail.from': 'ui@example.org' },
        reason: 'поганий порт',
      });
      // The refused server is not put to use (hardening.test.ts): nothing is configured, so no letter
      // is tried, and the settings say why by the class of the failure.
      const list = (await c.as('owner')('GET', '/settings')).json() as {
        mailStatus: { state: string; code: string };
      };
      expect(list.mailStatus.state).toBe('failed');
      expect(list.mailStatus.code).toMatch(/^(ECONNREFUSED|ESOCKET)$/);
      const res = await c.as('owner')('POST', '/settings/test-mail', {});
      expect(res.json()).toEqual({ delivery: 'not_configured' });
      expect(res.body).not.toContain('127.0.0.1');
    } finally {
      await wipe(c);
      await c.close();
    }
  }, 120_000);
});

describe('without any mail', () => {
  it('the test letter says "not configured" and nothing is sent', async () => {
    const c = await makeClientsKit('pset-nomail', { platform: BIG });
    try {
      const list = (await c.as('owner')('GET', '/settings')).json() as List;
      expect(list.mailReady).toBe(false);
      const res = await c.as('owner')('POST', '/settings/test-mail', {});
      expect(res.json()).toEqual({ delivery: 'not_configured' });
    } finally {
      await c.close();
    }
  }, 120_000);
});

describe('limits and the route table', () => {
  it('limits changes per user', async () => {
    const c = await makeClientsKit('pset-limit', {
      platform: { bulkRateLimit: { max: 2, timeWindowMs: 60_000 } },
    });
    try {
      await c.stepUp('owner');
      const call = () =>
        c.as('owner')('PATCH', '/settings', { values: { 'seller.name': 'ТОВ' }, reason: 'x' });
      expect((await call()).statusCode).toBe(200);
      expect((await call()).statusCode).toBe(200);
      expect((await call()).statusCode).toBe(429);
    } finally {
      await wipe(c);
      await c.close();
    }
  }, 120_000);

  it('limits the test letters to three a minute', async () => {
    const c = await makeClientsKit('pset-limit2', { platform: BIG });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 4; i += 1) {
        codes.push((await c.as('owner')('POST', '/settings/test-mail', {})).statusCode);
      }
      expect(codes).toEqual([200, 200, 200, 429]);
    } finally {
      await c.close();
    }
  }, 120_000);

  it('every changing route asks for a step-up, the reads do not', async () => {
    const c = await makeClientsKit('pset-table', { platform: BIG });
    try {
      const routes = c.k.app.platformRouteSteps.filter((r) => r.url.includes('/platform/settings'));
      const byKey = Object.fromEntries(routes.map((r) => [`${r.method} ${r.url}`, r.stepUp]));
      expect(byKey).toMatchObject({
        'GET /api/platform/settings': false,
        'PATCH /api/platform/settings': true,
        'PUT /api/platform/settings/:key': true,
        'DELETE /api/platform/settings/:key': true,
        'POST /api/platform/settings/test-mail': false,
      });
    } finally {
      await c.close();
    }
  }, 120_000);
});
