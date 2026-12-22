// СА-12 (ADR 0048), after the audit and the review: the mail target and its password, a server that
// is tried before it is used, what the journal keeps of open values, the letters to the owners, the
// journal of a rotation, an unreadable password, and the live mail of the background jobs.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { selfSignedCert, startFakeSmtp } from '../../mail/fake-smtp.js';
import { retireTransport } from '../../mail/index.js';
import type { RetryingTransport } from '../../mail/queue.js';
import type { ConsoleTransport } from '../../mail/transport.js';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';
import { createSecretBox } from './secret-box.js';
import { rotateSecrets } from './service.js';

const BIG = { bulkRateLimit: { max: 1000, timeWindowMs: 60_000 } };
const SECRET = 'smtp-Passw0rd-VERY-secret-12345';
const IBAN = 'UA213223130000026007233566001';
type Item = { key: string; set: boolean; value?: string };
type List = { items: Item[]; mailStatus: { state: string; code?: string } };
const item = (l: List, key: string) => l.items.find((i) => i.key === key)!;
const wipe = (c: ClientsKit) => c.k.db.platformSetting.deleteMany();
const outboxOf = (c: ClientsKit) => (c.k.app.mailTransport as ConsoleTransport).outbox;

describe('the mail target and its password', () => {
  let c: ClientsKit;
  beforeAll(async () => {
    c = await makeClientsKit('phard-target', { platform: BIG });
    await wipe(c);
  }, 600_000);
  afterAll(async () => {
    await wipe(c);
    await c.close();
  });

  it('a new host, port, user or sender drops the stored password and says so in the journal', async () => {
    await c.stepUp('owner');
    await c.as('owner')('PUT', '/settings/mail.password', { value: SECRET, reason: 'x' });
    const keys = {
      'mail.host': 'smtp-a.example.org',
      'mail.port': '2525',
      'mail.user': 'user-a',
      'mail.from': 'a@example.org',
    } as const;
    for (const [key, next] of Object.entries(keys)) {
      await c.as('owner')('PUT', '/settings/mail.password', { value: SECRET, reason: 'x' });
      const res = await c.as('owner')('PUT', `/settings/${key}`, { value: next, reason: 'мета' });
      expect(res.statusCode, key).toBe(200);
      expect(item(res.json() as List, 'mail.password').set, key).toBe(false);
    }
    const rows = await c.k.db.auditLog.findMany({
      where: { action: 'setting.mail_target_changed' },
    });
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => (r.after as { dropped: boolean }).dropped)).toBe(true);
    const text = JSON.stringify(rows.map((r) => [r.before, r.after]));
    expect(text).not.toContain('smtp-a.example.org');
    expect(text).not.toContain(SECRET);
  });

  it('the same value again, or another group, does not touch the password', async () => {
    await c.stepUp('owner');
    await c.as('owner')('PUT', '/settings/mail.password', { value: SECRET, reason: 'x' });
    const same = await c.as('owner')('PUT', '/settings/mail.host', {
      value: 'smtp-a.example.org',
      reason: 'те саме',
    });
    expect(item(same.json() as List, 'mail.password').set).toBe(true);
    const other = await c.as('owner')('PATCH', '/settings', {
      values: { 'seller.name': 'ТОВ' },
      reason: 'інше',
    });
    expect(item(other.json() as List, 'mail.password').set).toBe(true);
  });

  it('a clear of the host drops it too', async () => {
    await c.stepUp('owner');
    const res = await c.as('owner')('PATCH', '/settings', {
      values: { 'mail.host': null },
      reason: 'прибрали',
    });
    expect(item(res.json() as List, 'mail.password').set).toBe(false);
  });
});

describe('a mail server is tried before it is used', () => {
  let c: ClientsKit;
  let env: Awaited<ReturnType<typeof startFakeSmtp>>;
  let ui: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeAll(async () => {
    env = await startFakeSmtp({ ...selfSignedCert(), startTls: false });
    ui = await startFakeSmtp({ ...selfSignedCert(), startTls: false });
    c = await makeClientsKit(
      'phard-verify',
      { platform: BIG },
      {
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(env.port),
        SMTP_FROM: 'env@example.org',
      },
    );
    await wipe(c);
  }, 600_000);
  afterAll(async () => {
    await wipe(c);
    await c.close();
    await env.close();
    await ui.close();
  });
  const patch = (values: Record<string, string | null>) =>
    c.as('owner')('PATCH', '/settings', { values, reason: 'пошта' });

  it('a refused server is saved, reported by its code, and the previous one keeps working', async () => {
    await c.stepUp('owner');
    const bad = await patch({
      'mail.host': '127.0.0.1',
      'mail.port': '1',
      'mail.from': 'ui@example.org',
    });
    expect(bad.statusCode).toBe(200);
    const status = (bad.json() as List).mailStatus;
    expect(status.state).toBe('failed');
    expect(status.code).toMatch(/^[A-Z]{4,}$/);
    expect(bad.body).not.toContain('127.0.0.1:1');
    const mail = await c.as('owner')('POST', '/settings/test-mail', {});
    expect(mail.json()).toEqual({ delivery: 'sent' });
    expect(env.mails).toHaveLength(1);
    expect(ui.mails).toHaveLength(0);
    expect(c.k.logs.join('')).not.toContain(SECRET);
  });

  it('a good one is activated; a later bad one leaves the good one in use', async () => {
    await c.stepUp('owner');
    const good = await patch({ 'mail.port': String(ui.port) });
    expect((good.json() as List).mailStatus).toEqual({ state: 'platform' });
    await c.as('owner')('POST', '/settings/test-mail', {});
    expect(ui.mails).toHaveLength(1);
    const broken = await patch({ 'mail.port': '1' });
    expect((broken.json() as List).mailStatus.state).toBe('failed');
    await c.as('owner')('POST', '/settings/test-mail', {});
    // Still the one that worked: neither the broken one nor the environment.
    expect(ui.mails).toHaveLength(2);
    expect(env.mails).toHaveLength(1);
    const back = await patch({ 'mail.host': null });
    expect((back.json() as List).mailStatus).toEqual({ state: 'env' });
  });
});

describe('replaced retry queues', () => {
  it('are stopped after the delay and leave the list, not at once', () => {
    vi.useFakeTimers();
    try {
      const stop = vi.fn(async () => undefined);
      const old = { stop } as unknown as RetryingTransport;
      const list = [old];
      retireTransport(list, old, 1000);
      expect(stop).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1001);
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('open values in the journal and the letters to the owners', () => {
  let c: ClientsKit;
  beforeAll(async () => {
    c = await makeClientsKit('phard-notice', { platform: BIG });
    await wipe(c);
  }, 600_000);
  afterAll(async () => {
    await wipe(c);
    await c.close();
  });

  it('keeps before and after of open keys, masks the IBAN, and tells every active owner', async () => {
    const second = await c.k.user('owner2', 'owner');
    const gone = await c.k.user('owner3', 'owner');
    await c.k.db.platformUser.update({ where: { id: gone.id }, data: { disabledAt: new Date() } });
    await c.stepUp('owner');
    outboxOf(c).length = 0;
    await c.as('owner')('PATCH', '/settings', {
      values: { 'seller.name': 'ТОВ Перше', 'seller.iban': IBAN },
      reason: 'реквізити',
    });
    await c.as('owner')('PATCH', '/settings', {
      values: { 'seller.name': 'ТОВ Друге' },
      reason: 'нова назва',
    });
    const rows = await c.k.db.auditLog.findMany({
      where: { entityId: 'seller.name' },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows[1]).toMatchObject({
      before: { value: 'ТОВ Перше', state: 'set' },
      after: { value: 'ТОВ Друге', state: 'set' },
    });
    const ibanRow = await c.k.db.auditLog.findFirstOrThrow({ where: { entityId: 'seller.iban' } });
    expect(ibanRow.after).toMatchObject({ value: '…6001' });
    expect((ibanRow.after as { fingerprint: string }).fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(ibanRow)).not.toContain(IBAN);
    expect(JSON.stringify(ibanRow)).not.toContain('2335');

    const sent = outboxOf(c).filter((m) => m.kind === 'platform_notice');
    // Two changes, two active owners; the disabled one gets nothing.
    expect(sent.map((m) => m.to).sort()).toEqual(
      [c.k.email('owner'), second.email, c.k.email('owner'), second.email].sort(),
    );
    expect(sent.some((m) => m.to === gone.email)).toBe(false);
    const first = sent.find((m) => m.text.includes('seller.iban'))!;
    expect(first.subject).toContain('реквізити продавця');
    expect(first.text).toContain(c.k.email('owner'));
    expect(first.text).not.toContain(IBAN);
    expect(first.text).not.toContain('ТОВ');
    await c.k.db.auditLog.deleteMany({ where: { actor: { in: [second.email, gone.email] } } });
    await c.k.db.platformUser.deleteMany({ where: { id: { in: [second.id, gone.id] } } });
  });

  it('a payment key change is told without any value; the mail group and no-op saves are not', async () => {
    await c.stepUp('owner');
    outboxOf(c).length = 0;
    await c.as('owner')('PUT', '/settings/payment.apiKey', {
      value: 'pay-key-0123456789-ABCDEF',
      reason: 'ключ',
    });
    const sent = outboxOf(c).filter((m) => m.kind === 'platform_notice');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toContain('платіжн');
    expect(sent[0]!.text).toContain('payment.apiKey');
    expect(sent[0]!.text).not.toContain('pay-key-0123456789-ABCDEF');

    outboxOf(c).length = 0;
    await c.as('owner')('PATCH', '/settings', {
      values: { 'mail.from': 'who@example.org' },
      reason: 'пошта',
    });
    await c.as('owner')('PATCH', '/settings', {
      values: { 'seller.name': 'ТОВ Третє' },
      reason: 'ще раз',
    });
    await c.as('owner')('PATCH', '/settings', {
      values: { 'seller.name': 'ТОВ Третє' },
      reason: 'те саме',
    });
    expect(outboxOf(c).filter((m) => m.kind === 'platform_notice')).toHaveLength(1);
  });

  it('warns once at start that the key is a development one', () => {
    const warnings = c.k.logs.filter((l) => l.includes('development key derived')).length;
    expect(warnings).toBe(1);
  });
});

describe('rotation is journalled with counters only', () => {
  it('writes one row, with no key names and no values; nothing to do writes nothing', async () => {
    const oldKey = randomBytes(32);
    const c = await makeClientsKit('phard-rot', {
      settingsBox: createSecretBox({ current: oldKey }),
      platform: BIG,
    });
    try {
      await wipe(c);
      await c.stepUp('owner');
      await c.as('owner')('PUT', '/settings/alerts.token', {
        value: 'rot-token-0123456789',
        reason: 'x',
      });
      const box = createSecretBox({ current: randomBytes(32), previous: [oldKey] });
      const count = () => c.k.db.auditLog.count({ where: { action: 'setting.rotate' } });
      const was = await count();
      await rotateSecrets(c.k.db, box);
      const rows = await c.k.db.auditLog.findMany({
        where: { action: 'setting.rotate' },
        orderBy: { createdAt: 'desc' },
        take: 1,
      });
      expect(await count()).toBe(was + 1);
      expect(rows[0]).toMatchObject({
        actor: 'cli:platform:rotate-secrets',
        userId: null,
        after: { rotated: 1, unchanged: 0, unreadable: 0 },
      });
      expect(JSON.stringify(rows)).not.toContain('alerts.token');
      await rotateSecrets(c.k.db, box);
      expect(await count()).toBe(was + 1);
    } finally {
      await wipe(c);
      await c.close();
    }
  }, 120_000);
});
