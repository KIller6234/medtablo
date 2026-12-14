import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import {
  ConsoleTransport,
  createMailTransport,
  cabinetLink,
  invitationMail,
  maskEmail,
  passwordResetMail,
  SmtpTransport,
} from './index.js';

const SESSION = 'session-secret-session-secret-session-123';
const prod = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://x:y@127.0.0.1:1/z',
  SESSION_SECRET: SESSION,
  PUBLIC_URL: 'https://app.example.org',
};
const smtp = { SMTP_HOST: 'smtp.example.org', SMTP_PORT: '2525', SMTP_FROM: 'noreply@example.org' };
const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

describe('SMTP configuration', () => {
  it('is absent without the variables and the transport is the console one', () => {
    const config = loadConfig({});
    expect(config.smtp).toBeUndefined();
    expect(createMailTransport(config, log())).toBeInstanceOf(ConsoleTransport);
  });

  it('is on only with the host and the sender', () => {
    expect(loadConfig({ SMTP_HOST: 'smtp.example.org' }).smtp).toBeUndefined();
    expect(loadConfig({ SMTP_FROM: 'a@example.org' }).smtp).toBeUndefined();
    const config = loadConfig({ ...smtp, SMTP_USER: 'u', SMTP_PASS: 'p' });
    expect(config.smtp).toEqual({
      host: 'smtp.example.org',
      port: 2525,
      user: 'u',
      pass: 'p',
      from: 'noreply@example.org',
    });
    expect(createMailTransport(config, log())).toBeInstanceOf(SmtpTransport);
  });

  it('refuses a bad port', () => {
    expect(() => loadConfig({ ...smtp, SMTP_PORT: '70000' })).toThrow(/SMTP_PORT/);
  });

  it('the stub does not pretend to deliver', async () => {
    const transport = createMailTransport(loadConfig(smtp), log());
    await expect(
      transport.send({ to: 'a@example.org', subject: 's', text: 't', kind: 'invitation' }),
    ).rejects.toThrow(/not implemented/);
  });
});

describe('console transport', () => {
  const message = {
    to: 'olena@example.org',
    subject: 'Тема',
    text: 'Посилання: https://x/organization/invite?token=SECRET',
    kind: 'invitation' as const,
  };

  it('outside production keeps the mail and prints the link', async () => {
    const l = log();
    const transport = new ConsoleTransport({ isProduction: false, log: l });
    await transport.send(message);
    expect(transport.outbox).toEqual([message]);
    expect(JSON.stringify(l.info.mock.calls)).toContain('token=SECRET');
  });

  it('in production neither keeps nor prints the body, and FAILS instead of "sending"', async () => {
    const l = log();
    const transport = new ConsoleTransport({ isProduction: true, log: l });
    await expect(transport.send(message)).rejects.toThrow('SMTP is not configured');
    expect(transport.outbox).toEqual([]);
    const printed = JSON.stringify([l.info.mock.calls, l.warn.mock.calls, l.error.mock.calls]);
    expect(printed).not.toContain('SECRET');
    expect(printed).not.toContain('olena@example.org');
  });

  it('the outbox is bounded', async () => {
    const transport = new ConsoleTransport({ isProduction: false, log: log() });
    for (let i = 0; i < 150; i++) await transport.send({ ...message, subject: String(i) });
    expect(transport.outbox).toHaveLength(100);
    expect(transport.outbox.at(-1)?.subject).toBe('149');
  });
});

describe('templates (uk)', () => {
  it('the invitation names the clinic, the role and the expiry, and carries the link once', () => {
    const m = invitationMail({
      link: 'https://x/organization/invite?token=T',
      clinic: 'Поліклініка №1',
      role: 'editor',
      days: 7,
      inviter: 'Олена',
    });
    expect(m.kind).toBe('invitation');
    expect(m.subject).toContain('Поліклініка №1');
    expect(m.text).toContain('редактор розкладу');
    expect(m.text).toContain('7');
    expect(m.text).toContain('Олена запрошує');
    expect(m.text.match(/token=T/g)).toHaveLength(1);
  });

  it('strips line breaks from the clinic, the inviter and the login (no header injection)', () => {
    const inv = invitationMail({
      link: 'https://x/organization/invite#token=T',
      clinic: 'Клініка\r\nBcc: evil@example.org',
      role: 'viewer',
      days: 7,
      inviter: 'Ім\nя',
    });
    expect(inv.subject).not.toMatch(/[\r\n]/);
    expect(inv.text.split('\n')).not.toContain('Bcc: evil@example.org');
    const reset = passwordResetMail({
      link: 'https://x/organization/reset-password#token=T',
      login: 'olena',
      clinic: 'A\r\nB',
    });
    expect(reset.subject).not.toMatch(/[\r\n]/);
  });

  it('links carry the token in the fragment, never in the query', () => {
    const link = cabinetLink(
      { publicUrl: 'https://x.example', cabinetBasePath: '/organization' },
      'invite',
      'T-1_a',
    );
    expect(link).toBe('https://x.example/organization/invite#token=T-1_a');
    expect(new URL(link).search).toBe('');
  });

  it('the reset mail names the login and says how long the link lives', () => {
    const m = passwordResetMail({
      link: 'https://x/organization/reset-password?token=T',
      login: 'olena',
      clinic: 'Поліклініка №1',
    });
    expect(m.kind).toBe('password_reset');
    expect(m.text).toContain('olena');
    expect(m.text).toContain('1 годин');
  });
});

describe('maskEmail', () => {
  it('keeps the domain and the first letter only', () => {
    expect(maskEmail('olena.k@example.org')).toBe('o***@example.org');
    expect(maskEmail('a@example.org')).toBe('a***@example.org');
    expect(maskEmail('broken')).toBe('***');
  });
});

describe('production configuration still loads without SMTP', () => {
  it('uses the console transport that keeps nothing', () => {
    const transport = createMailTransport(loadConfig(prod), log());
    expect(transport).toBeInstanceOf(ConsoleTransport);
  });
});
