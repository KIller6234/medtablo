// Audit of Д4: user text in mails, SMTP settings, ceilings per recipient and per clinic.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createRecipientLimiter } from '../users/invitation-limits.js';
import { emailVerificationMail, invitationMail, oneLine, passwordResetMail } from './templates.js';

describe('user text in a mail', () => {
  it('drops control and direction characters', () => {
    expect(oneLine('а\0б\u0085в\u202Eг\u2066д\u2028е')).toBe('а б в г д е');
  });

  it('defuses addresses in the clinic, the inviter and the login, but not our link', () => {
    const link = 'https://board.example.org/organization/x#token=t';
    const evil = 'Зайдіть http://evil.example або WWW.evil.example';
    for (const mail of [
      invitationMail({ link, clinic: evil, inviter: evil, role: 'viewer', days: 7 }),
      passwordResetMail({ link, clinic: evil, login: evil }),
      emailVerificationMail({ link, clinic: evil, login: evil }),
    ]) {
      const rest = `${mail.subject}\n${mail.text.replace(link, '')}`;
      expect(rest).not.toContain('://');
      expect(rest.toLowerCase()).not.toContain('www.');
      expect(mail.text).toContain(link);
    }
  });
});

describe('configuration', () => {
  const smtp = { SMTP_HOST: 'mail.example.org', SMTP_FROM: 'a@example.org' };
  const prod = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://x:y@127.0.0.1:1/z',
    SESSION_SECRET: 'session-secret-session-secret-session-123',
  };

  it('wants the SMTP user and password together', () => {
    expect(() => loadConfig({ ...smtp, SMTP_USER: 'u' })).toThrow(/SMTP_PASS/);
    expect(() => loadConfig({ ...smtp, SMTP_PASS: 'p' })).toThrow(/SMTP_USER/);
    expect(loadConfig(smtp).smtp?.user).toBeUndefined();
  });

  it('wants an https PUBLIC_URL in production, except on this machine', () => {
    expect(() => loadConfig({ ...prod, PUBLIC_URL: 'http://board.example.org' })).toThrow(
      /PUBLIC_URL: must be https/,
    );
    for (const url of [
      'https://display.itbells.app',
      'http://127.0.0.1:3000',
      'http://localhost',
    ]) {
      expect(loadConfig({ ...prod, PUBLIC_URL: url }).publicUrl).toBe(url);
    }
  });
});

describe('ceilings of a day', () => {
  const clock = () => 0;

  it('limits the invitations of one clinic', () => {
    const l = createRecipientLimiter(clock);
    for (let i = 0; i < 50; i += 1) {
      l.check('org', `p${i}@example.org`);
      l.record('org', `p${i}@example.org`);
    }
    expect(() => l.check('org', 'next@example.org')).toThrow();
    expect(() => l.check('other', 'next@example.org')).not.toThrow();
  });

  it('limits verification mails per address and per clinic, together with invitations', () => {
    const l = createRecipientLimiter(clock);
    for (let i = 0; i < 10; i += 1) l.recordVerification(`o${i}`, 'victim@example.org');
    expect(l.verificationWaitMs('new', 'victim@example.org')).toBe(86_400_000);
    for (let i = 0; i < 50; i += 1) l.record('org', `p${i}@example.org`);
    for (let i = 0; i < 10; i += 1) l.recordVerification('org', `v${i}@example.org`);
    expect(l.verificationWaitMs('org', 'fresh@example.org')).toBeGreaterThan(0);
    expect(l.verificationWaitMs('other', 'fresh@example.org')).toBe(0);
  });
});
