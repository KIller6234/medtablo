// СА-12 (ADR 0048): the routes of the platform settings. The point of most of these tests: a secret
// never comes back, never reaches the journal or the log, and only the owner with a fresh step-up
// can change anything.
import { randomBytes } from 'node:crypto';
import { PLATFORM_SETTINGS } from '@medtablo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';
import { errCode } from '../test-kit.js';
import { createSecretBox } from './secret-box.js';

const SECRET = 'smtp-Passw0rd-VERY-secret-12345';
const TOKEN = 'ua-alarm-token-ABCDEF0123456789';
const BOT = `123456789:${'Zz9'.repeat(12)}`;
const masterKey = randomBytes(32);
let c: ClientsKit;

type Item = {
  key: string;
  secret: boolean;
  set: boolean;
  value?: string;
  updatedBy: string | null;
  updatedAt: string | null;
  unreadable?: boolean;
  envSet?: boolean;
};
type List = { items: Item[]; canEdit: boolean; secretsAvailable: boolean; mailReady: boolean };
const item = (list: List, key: string): Item => list.items.find((i) => i.key === key)!;
const put = (key: string, value: string, extra: object = {}) =>
  c.as('owner')('PUT', `/settings/${key}`, { value, reason: 'налаштування', ...extra });

beforeAll(async () => {
  c = await makeClientsKit('pset', {
    settingsBox: createSecretBox({ current: masterKey }),
    platform: { bulkRateLimit: { max: 1000, timeWindowMs: 60_000 } },
  });
  await c.k.db.platformSetting.deleteMany();
}, 600_000);
afterAll(async () => {
  await c.k.db.platformSetting.deleteMany();
  await c.k.db.auditLog
    .deleteMany({ where: { entity: 'platform_setting' } })
    .catch(() => undefined);
  await c.close();
});

describe('reading', () => {
  it('lists every key of the registry, unset, for the owner and the manager; anonymous gets 401', async () => {
    for (const who of ['owner', 'manager'] as const) {
      const res = await c.as(who)('GET', '/settings');
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const list = res.json() as List;
      expect(list.items.map((i) => i.key)).toEqual(PLATFORM_SETTINGS.map((s) => s.key));
      expect(list.items.every((i) => !i.set)).toBe(true);
      expect(list.canEdit).toBe(who === 'owner');
      expect(list.secretsAvailable).toBe(true);
    }
    expect((await c.as(null)('GET', '/settings')).statusCode).toBe(401);
  });
});

describe('changing', () => {
  it('needs a step-up, even for the owner; nothing is saved without it', async () => {
    const refused = await put('mail.password', SECRET);
    expect(refused.statusCode).toBe(403);
    expect(errCode(refused)).toBe('step_up_required');
    expect(await c.k.db.platformSetting.count()).toBe(0);
  });

  it('a manager can change nothing, with or without a step-up', async () => {
    await c.stepUp('manager');
    const calls = [
      ['PUT', '/settings/mail.password', { value: SECRET, reason: 'x' }],
      ['DELETE', '/settings/mail.password', { reason: 'x' }],
      ['PATCH', '/settings', { values: { 'seller.name': 'x' }, reason: 'x' }],
      ['POST', '/settings/test-mail', {}],
    ] as const;
    for (const [method, url, payload] of calls) {
      expect((await c.as('manager')(method, url, payload)).statusCode, `${method} ${url}`).toBe(
        403,
      );
    }
    expect(await c.k.db.platformSetting.count()).toBe(0);
  });

  it('stores a secret sealed, answers only "set", and keeps it out of the journal and the log', async () => {
    await c.stepUp('owner');
    const res = await put('mail.password', SECRET);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const entry = item(res.json() as List, 'mail.password');
    expect(entry).toMatchObject({ set: true, secret: true, updatedBy: c.k.email('owner') });
    expect(entry).not.toHaveProperty('value');
    expect(res.body).not.toContain(SECRET);

    const row = await c.k.db.platformSetting.findUniqueOrThrow({ where: { key: 'mail.password' } });
    expect(row.secret).toBe(true);
    expect(row.value).toMatch(/^s1\.[0-9a-f]{8}\./);
    expect(row.value).not.toContain(SECRET);

    for (const who of ['owner', 'manager'] as const) {
      const listed = await c.as(who)('GET', '/settings');
      expect(listed.body).not.toContain(SECRET);
      expect(item(listed.json() as List, 'mail.password')).toMatchObject({ set: true });
    }

    const rows = await c.k.db.auditLog.findMany({
      where: { entity: 'platform_setting', entityId: 'mail.password' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'setting.set', actorType: 'platform' });
    expect(JSON.stringify(rows)).not.toContain(SECRET);
    expect(JSON.stringify(rows)).not.toContain(row.value);
    expect(c.k.logs.join('')).not.toContain(SECRET);
  });

  it('keeps the other keys and the journal free of the value when it is replaced', async () => {
    await c.stepUp('owner');
    const next = `${SECRET}-new`;
    expect((await put('mail.password', next)).statusCode).toBe(200);
    const rows = await c.k.db.auditLog.findMany({ where: { entityId: 'mail.password' } });
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain(next);
    expect(JSON.stringify(rows)).not.toContain('-new');
  });

  it('saves the open keys of a group at once and shows their values to both roles', async () => {
    await c.stepUp('owner');
    const res = await c.as('owner')('PATCH', '/settings', {
      values: {
        'seller.name': '  ТОВ «Приклад»  ',
        'seller.iban': 'UA21 3223 1300 0002 6007 2335 6600 1',
        'seller.taxId': '12345678',
      },
      reason: 'реквізити',
    });
    expect(res.statusCode).toBe(200);
    for (const who of ['owner', 'manager'] as const) {
      const list = (await c.as(who)('GET', '/settings')).json() as List;
      expect(item(list, 'seller.name').value).toBe('ТОВ «Приклад»');
      expect(item(list, 'seller.iban').value).toBe('UA213223130000026007233566001');
    }
    const cleared = await c.as('owner')('PATCH', '/settings', {
      values: { 'seller.taxId': null, 'seller.name': '' },
      reason: 'очищення',
    });
    expect(cleared.statusCode).toBe(200);
    const list = cleared.json() as List;
    expect(item(list, 'seller.taxId').set).toBe(false);
    expect(item(list, 'seller.name').set).toBe(false);
    expect(item(list, 'seller.iban').set).toBe(true);
  });

  it('refuses secrets in the group route, unknown keys, bad values and extra fields (400)', async () => {
    await c.stepUp('owner');
    const bad = [
      { values: { 'mail.password': 'x' }, reason: 'r' },
      { values: { 'nope.key': 'x' }, reason: 'r' },
      { values: { 'seller.iban': 'UA00' }, reason: 'r' },
      { values: {}, reason: 'r' },
      { values: { 'seller.name': 'x' } },
      { values: { 'seller.name': 'x' }, reason: 'r', extra: 1 },
    ];
    for (const payload of bad) {
      expect((await c.as('owner')('PATCH', '/settings', payload)).statusCode).toBe(400);
    }
  });

  it('checks a single value and does not repeat it in the error', async () => {
    await c.stepUp('owner');
    const bad = await put('alerts.token', 'short key');
    expect(bad.statusCode).toBe(400);
    expect(errCode(bad)).toBe('invalid_value');
    expect(bad.body).not.toContain('short key');
    expect((await put('nope.key', 'x')).statusCode).toBe(404);
    expect((await put('__proto__', 'x')).statusCode).toBe(404);
    expect((await put('alerts.token', TOKEN, { reason: '' })).statusCode).toBe(400);
    expect((await put('alerts.token', TOKEN, { extra: 1 })).statusCode).toBe(400);
    expect((await c.as('owner')('PUT', '/settings/alerts.token', { reason: 'x' })).statusCode).toBe(
      400,
    );
    expect((await put('alerts.token', 'x'.repeat(2000))).statusCode).toBe(400);
  });

  it('deletes a secret; clearing something that is not set changes nothing and is not journalled', async () => {
    await c.stepUp('owner');
    expect((await put('telegram.botToken', BOT)).statusCode).toBe(200);
    const gone = await c.as('owner')('DELETE', '/settings/telegram.botToken', {
      reason: 'вимкнено',
    });
    expect(gone.statusCode).toBe(200);
    expect(item(gone.json() as List, 'telegram.botToken').set).toBe(false);
    expect(await c.k.db.platformSetting.count({ where: { key: 'telegram.botToken' } })).toBe(0);
    const before = await c.k.db.auditLog.count({ where: { entityId: 'telegram.botToken' } });
    expect(before).toBe(2);
    const again = await c.as('owner')('DELETE', '/settings/telegram.botToken', {
      reason: 'ще раз',
    });
    expect(again.statusCode).toBe(200);
    expect(await c.k.db.auditLog.count({ where: { entityId: 'telegram.botToken' } })).toBe(2);
    expect((await c.as('owner')('DELETE', '/settings/nope.key', { reason: 'x' })).statusCode).toBe(
      404,
    );
  });
});

describe('what the database holds', () => {
  it('a sealed value copied to another key does not open there (the name is the associated data)', async () => {
    await c.stepUp('owner');
    expect((await put('alerts.token', TOKEN)).statusCode).toBe(200);
    const row = await c.k.db.platformSetting.findUniqueOrThrow({ where: { key: 'alerts.token' } });
    await c.k.db.platformSetting.upsert({
      where: { key: 'payment.apiKey' },
      create: { key: 'payment.apiKey', value: row.value, secret: true, updatedBy: 'attacker' },
      update: { value: row.value, secret: true },
    });
    const list = (await c.as('owner')('GET', '/settings')).json() as List;
    expect(item(list, 'payment.apiKey')).toMatchObject({ set: true, unreadable: true });
    expect(item(list, 'alerts.token')).toMatchObject({ set: true });
    expect(item(list, 'alerts.token').unreadable).toBeUndefined();
    await c.k.db.platformSetting.delete({ where: { key: 'payment.apiKey' } });
  });

  it('the database itself refuses a secret that is not sealed', async () => {
    await expect(
      c.k.db.platformSetting.create({
        data: { key: 'payment.apiKey', value: 'plain-text-secret', secret: true, updatedBy: 'x' },
      }),
    ).rejects.toThrow();
  });
});
