// The app with SMTP configured: repeats are on, a failed first attempt is reported as such, the
// repeat of a link dies with the link, and no log line carries an address, a link or the password.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';
import { selfSignedCert, startFakeSmtp } from './fake-smtp.js';
import type { RetryingTransport } from './queue.js';
import { ConsoleTransport, type MailMessage } from './transport.js';

let k: Kit;
let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
let refusal: string | undefined;
const config = () =>
  loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'info',
    CORS_ORIGINS: ORIGIN,
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.port),
    SMTP_USER: 'display@example.org',
    SMTP_PASS: 'S3cret-pass@',
    SMTP_FROM: 'display@example.org',
  });
const requestReset = async () => {
  const res = await k.app.inject({
    method: 'POST',
    url: '/api/auth/password-reset/request',
    payload: { identifier: 'wire-admin@example.org' },
    headers: { origin: ORIGIN },
  });
  await k.app.recovery.idle();
  await k.app.auditIdle();
  return res;
};

beforeAll(async () => {
  smtp = await startFakeSmtp({ ...selfSignedCert(), startTls: false, rcptReply: () => refusal });
  k = await makeKit({
    prefix: 'wire',
    logLevel: 'info',
    app: { config: config(), mail: { resetMinMs: 10 } },
  });
  await k.db.user.update({
    where: { login: 'wire-admin' },
    data: { email: 'wire-admin@example.org' },
  });
}, 600_000);
beforeEach(() => {
  refusal = undefined;
});
afterAll(async () => {
  await k.close();
  await smtp.close();
});

describe('mail through the app', () => {
  it('sends the reset link by SMTP', async () => {
    expect((await requestReset()).statusCode).toBe(202);
    expect(smtp.mails.at(-1)?.to).toEqual(['wire-admin@example.org']);
    expect((k.app.mailTransport as RetryingTransport).pendingCount()).toBe(0);
  });

  it('says "failed" after a temporary refusal, queues a repeat and leaks nothing', async () => {
    refusal = '451 4.3.0 <boss-wire@example.org> later';
    const res = await k.call('POST', '/api/invitations', 'admin', {
      email: 'boss-wire@example.org',
      role: 'editor',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ delivery: 'failed' });
    expect(res.json()).not.toHaveProperty('devLink');
    expect((k.app.mailTransport as RetryingTransport).pendingCount()).toBe(1);
    const log = k.logs.join('');
    expect(log).toContain('mail delivery failed');
    for (const secret of ['boss-wire@', 'wire-admin@', 'S3cret', '#token=']) {
      expect(log).not.toContain(secret);
    }
  });
});

describe('a repeat dies with its link', () => {
  let plain: Kit;
  const outbox = () => (plain.app.mailTransport as ConsoleTransport).outbox;
  const wanted = (m: MailMessage) => m.retry!.stillWanted!();

  beforeAll(async () => {
    plain = await makeKit({ prefix: 'wire2', app: { mail: { resetMinMs: 10 } } });
    await plain.db.user.update({
      where: { login: 'wire2-admin' },
      data: { email: 'wire2-admin@example.org' },
    });
  }, 600_000);
  afterAll(async () => {
    await plain.close();
  });

  it('a revoked invitation is not mailed again', async () => {
    const res = await plain.call('POST', '/api/invitations', 'admin', {
      email: 'new-wire2@example.org',
      role: 'viewer',
    });
    const id = res.json<{ invitation: { id: string } }>().invitation.id;
    const message = outbox().at(-1)!;
    expect(message.retry?.key).toBe(`invitation:${id}`);
    expect(await wanted(message)).toBe(true);
    await plain.call('DELETE', `/api/invitations/${id}`, 'admin');
    expect(await wanted(message)).toBe(false);
  });

  it('a used or replaced reset link is not mailed again', async () => {
    await plain.app.inject({
      method: 'POST',
      url: '/api/auth/password-reset/request',
      payload: { identifier: 'wire2-admin@example.org' },
      headers: { origin: ORIGIN },
    });
    await plain.app.recovery.idle();
    const message = outbox().at(-1)!;
    expect(message.kind).toBe('password_reset');
    expect(await wanted(message)).toBe(true);
    await plain.db.passwordResetToken.updateMany({
      where: { organizationId: plain.ids.org },
      data: { usedAt: new Date(plain.clock.now()) },
    });
    expect(await wanted(message)).toBe(false);
  });
});
