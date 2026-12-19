// The real SMTP transport against an in-process server: TLS rules, sanitised errors, injection.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SmtpConfig } from '../config.js';
import { selfSignedCert, startFakeSmtp, type FakeSmtpOptions } from './fake-smtp.js';
import {
  isRecipientRefused,
  MailDeliveryError,
  smtpOptions,
  SmtpTransport,
  type MailMessage,
} from './transport.js';

let pem: { key: string; cert: string };
const servers: { close(): Promise<void> }[] = [];
beforeAll(() => {
  pem = selfSignedCert();
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function fake(extra: Partial<FakeSmtpOptions> = {}) {
  const server = await startFakeSmtp({ ...pem, ...extra });
  servers.push(server);
  return server;
}
const config = (port: number): SmtpConfig => ({
  host: 'localhost',
  port,
  user: 'display@example.org',
  pass: 'S3cret-pass@',
  from: 'МедТабло <display@example.org>',
});
const message: MailMessage = {
  to: 'olena@example.org',
  subject: 'Запрошення',
  text: 'Посилання: https://x.example/organization/invite#token=SECRETTOKEN',
  kind: 'invitation',
};
const failure = async (p: Promise<unknown>): Promise<MailDeliveryError> => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(MailDeliveryError);
  return err as MailDeliveryError;
};
const expectClean = (err: Error) => {
  const all = `${err.message} ${err.stack} ${JSON.stringify(err)}`;
  for (const secret of ['olena', 'S3cret', 'SECRETTOKEN', 'display@']) {
    expect(all).not.toContain(secret);
  }
};

describe('TLS options', () => {
  it('uses implicit TLS on 465 and obligatory STARTTLS elsewhere, with certificate checks', () => {
    const secure = smtpOptions({ ...config(465), host: 'mail.example.org' }, true);
    expect(secure).toMatchObject({ secure: true, tls: { rejectUnauthorized: true } });
    for (const port of [25, 587, 2525]) {
      expect(smtpOptions({ ...config(port), host: 'mail.example.org' }, true)).toMatchObject({
        secure: false,
        requireTLS: true,
        ignoreTLS: false,
        tls: { rejectUnauthorized: true },
      });
    }
    const o = smtpOptions({ ...config(587), host: 'mail.example.org' }, true);
    expect(o.connectionTimeout).toBeGreaterThan(0);
    expect(o.greetingTimeout).toBeGreaterThan(0);
    expect(o.socketTimeout).toBeGreaterThan(0);
  });

  it('allows plain text only to a local catcher (Mailpit) outside production', () => {
    expect(smtpOptions(config(1025), false)).toMatchObject({ requireTLS: false, ignoreTLS: true });
    expect(smtpOptions(config(1025), true)).toMatchObject({ requireTLS: true, ignoreTLS: false });
    const remote = smtpOptions({ ...config(1025), host: 'mail.example.org' }, false);
    expect(remote).toMatchObject({ requireTLS: true, ignoreTLS: false });
  });
});

describe('delivery', () => {
  it('delivers over STARTTLS with authentication and UTF-8 text', async () => {
    const server = await fake();
    await new SmtpTransport(config(server.port), { isProduction: true, ca: pem.cert }).send(
      message,
    );
    expect(server.mails).toHaveLength(1);
    const [mail] = server.mails;
    expect(mail).toMatchObject({
      from: 'display@example.org',
      to: ['olena@example.org'],
      secure: true,
      auth: { user: 'display@example.org', pass: 'S3cret-pass@' },
    });
    expect(mail!.data).toContain('Subject: =?UTF-8?');
  });

  it('delivers over implicit TLS', async () => {
    const server = await fake({ implicitTls: true });
    await new SmtpTransport(config(server.port), {
      isProduction: true,
      ca: pem.cert,
      secure: true,
    }).send(message);
    expect(server.mails[0]?.secure).toBe(true);
    expect(server.commands).not.toContain('STARTTLS');
  });

  it('refuses a server without STARTTLS and sends neither password nor mail', async () => {
    const server = await fake({ startTls: false });
    const err = await failure(
      new SmtpTransport(config(server.port), { isProduction: true, ca: pem.cert }).send(message),
    );
    expect(server.mails).toHaveLength(0);
    expect(server.commands).not.toContain('AUTH');
    expectClean(err);
  });

  it('refuses an untrusted certificate', async () => {
    const server = await fake();
    const err = await failure(
      new SmtpTransport(config(server.port), { isProduction: true }).send(message),
    );
    expect(server.mails).toHaveLength(0);
    expect(server.commands).not.toContain('AUTH');
    expectClean(err);
  });

  it('tells a temporary refusal from a permanent one, without the address in the error', async () => {
    let reply = '451 4.3.0 <olena@example.org> try later';
    const server = await fake({ rcptReply: () => reply });
    const transport = new SmtpTransport(config(server.port), { isProduction: true, ca: pem.cert });
    const temporary = await failure(transport.send(message));
    expect(temporary).toMatchObject({ transient: true, responseCode: 451, command: 'RCPT TO' });
    expect(isRecipientRefused(temporary)).toBe(false);
    expectClean(temporary);
    reply = '550 5.1.1 <olena@example.org> no such user';
    const permanent = await failure(transport.send(message));
    expect(permanent).toMatchObject({ transient: false, responseCode: 550, command: 'RCPT TO' });
    expect(isRecipientRefused(permanent)).toBe(true);
    reply = '552 5.2.2 mailbox full';
    expect(isRecipientRefused(await failure(transport.send(message)))).toBe(false);
    expectClean(permanent);
  });

  it('treats a refused connection as temporary', async () => {
    const server = await fake();
    const { port } = server;
    await server.close();
    servers.length = 0;
    const err = await failure(
      new SmtpTransport(config(port), { isProduction: true }).send(message),
    );
    expect(err.transient).toBe(true);
    expectClean(err);
  });

  it.each([
    ['to', 'a@example.org\r\nBcc: evil@example.org'],
    ['to', 'a@example.org, evil@example.org'],
    ['to', 'a@example.org\nevil'],
    ['subject', 'Тема\r\nBcc: evil@example.org'],
    ['subject', 'Тема\u2028далі'],
  ])('refuses a line break or a second address in %s (%j)', async (field, value) => {
    const server = await fake();
    const transport = new SmtpTransport(config(server.port), { isProduction: true, ca: pem.cert });
    const err = await failure(transport.send({ ...message, [field]: value }));
    expect(err.transient).toBe(false);
    expect(server.commands).toHaveLength(0);
    expect(err.message).not.toContain('evil');
  });

  it('refuses a sender with a line break', async () => {
    const server = await fake();
    const transport = new SmtpTransport(
      { ...config(server.port), from: 'a@example.org\r\nBcc: evil@example.org' },
      { isProduction: true, ca: pem.cert },
    );
    await failure(transport.send(message));
    expect(server.commands).toHaveLength(0);
  });
});
