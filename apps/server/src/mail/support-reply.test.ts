import { describe, expect, it } from 'vitest';
import { supportReplyMail } from './templates.js';

describe('supportReplyMail (ADR 0047)', () => {
  const base = {
    clinic: 'Поліклініка',
    subject: 'Екран не показує розклад',
    status: 'waiting_client' as const,
  };

  it('says that there is an answer and where to read it, in Ukrainian by default', () => {
    const m = supportReplyMail({ ...base, cabinetUrl: 'https://x.example.org/organization/' });
    expect(m.kind).toBe('support_reply');
    expect(m.subject).toBe('МедТабло: відповідь підтримки (Поліклініка)');
    expect(m.text).toContain('Підтримка чекає вашої відповіді.');
    expect(m.text).toContain('вкладка «Підтримка»');
    expect(m.text).toContain('https://x.example.org/organization/');
  });

  it('has an English version and a text for each status', () => {
    const en = supportReplyMail({ ...base, en: true, status: 'resolved' });
    expect(en.subject).toContain('an answer from support');
    expect(en.text).toContain('marked as resolved');
    expect(supportReplyMail({ ...base, status: 'in_progress' }).text).toContain('в роботі');
  });

  it('makes no link or address out of a typed subject or clinic name', () => {
    const m = supportReplyMail({
      clinic: 'a.b http://evil.test',
      subject: 'www.evil.test, x@evil.test https://evil.test',
      status: 'in_progress',
    });
    expect(`${m.subject}\n${m.text}`).not.toMatch(/https?:\/\/|www\.|@/);
    expect(m.text).not.toMatch(/\n[^\n]*\r/);
  });

  it('carries no line break from the subject into a header', () => {
    const m = supportReplyMail({ ...base, clinic: 'A\r\nBcc: x@y.z' });
    expect(m.subject).not.toMatch(/[\r\n]/);
  });
});
