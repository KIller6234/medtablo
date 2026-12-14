// Extra edge cases of the mail layer (P1.17): the development link never leaves a production
// or a real-SMTP server, links are URL-safe, masking never reveals the local part.
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { devLinkAllowed } from '../users/invitation-routes.js';
import { cabinetLink, ConsoleTransport, maskEmail, SmtpTransport } from './index.js';

const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const prod = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://x:y@127.0.0.1:1/z',
  SESSION_SECRET: 'session-secret-session-secret-session-123',
  PUBLIC_URL: 'https://app.example.org',
};
const smtp = { SMTP_HOST: 'smtp.example.org', SMTP_PORT: '2525', SMTP_FROM: 'noreply@example.org' };

describe('devLinkAllowed', () => {
  it('is on only for the console transport outside production', () => {
    const dev = loadConfig({});
    expect(devLinkAllowed(dev, new ConsoleTransport({ isProduction: false, log: log() }))).toBe(
      true,
    );
  });

  it('is off in production even with the console transport', () => {
    const config = loadConfig(prod);
    expect(devLinkAllowed(config, new ConsoleTransport({ isProduction: true, log: log() }))).toBe(
      false,
    );
  });

  it('is off with a real (SMTP) transport even outside production', () => {
    const config = loadConfig(smtp);
    expect(config.smtp).toBeDefined();
    expect(devLinkAllowed(config, new SmtpTransport(config.smtp!))).toBe(false);
  });
});

describe('cabinetLink', () => {
  it('encodes the token and is relative without PUBLIC_URL', () => {
    const rel = { publicUrl: undefined, cabinetBasePath: '/organization' };
    expect(cabinetLink(rel, 'invite', 'a b/c')).toBe('/organization/invite#token=a%20b%2Fc');
    expect(
      cabinetLink(
        { publicUrl: 'https://x.org', cabinetBasePath: '/organization' },
        'reset-password',
        'T',
      ),
    ).toBe('https://x.org/organization/reset-password#token=T');
  });

  it('follows CABINET_BASE_PATH, never a literal path', () => {
    expect(
      cabinetLink({ publicUrl: 'https://x.org', cabinetBasePath: '/clinic/app' }, 'invite', 'T'),
    ).toBe('https://x.org/clinic/app/invite#token=T');
  });
});

describe('maskEmail edge cases', () => {
  it('never shows more than the first character of the local part', () => {
    const masked = maskEmail('very.long.local.part.with.secrets@example.org');
    expect(masked).toBe('v***@example.org');
    expect(maskEmail('')).toBe('***');
    expect(maskEmail('@example.org')).toBe('***');
    expect(maskEmail('Іван@example.org')).not.toContain('ван');
  });
});

describe('SmtpTransport placeholder', () => {
  it('rejects instead of pretending to deliver', async () => {
    const config = loadConfig(smtp);
    await expect(
      new SmtpTransport(config.smtp!).send({
        to: 'a@example.org',
        subject: 's',
        text: 't',
        kind: 'invitation',
      }),
    ).rejects.toThrow(/not implemented/);
  });
});
