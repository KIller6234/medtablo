import { describe, expect, it } from 'vitest';
import {
  MAIL_TEMPLATE_DEFAULTS,
  MAIL_TEMPLATE_KINDS,
  MAIL_TEMPLATE_LANGS,
  MAIL_PLACEHOLDERS,
  MAIL_TEMPLATE_LIMITS,
  mailTemplateProblems,
  renderMailTemplate,
} from './mail-template.js';

const ok = { subject: 'Hello {{orgName}}', body: 'Open {{link}} please' };

describe('mailTemplateProblems', () => {
  it('accepts a template with the link and known placeholders', () => {
    expect(mailTemplateProblems('password_reset', ok)).toEqual([]);
    expect(
      mailTemplateProblems('invitation', { ...ok, body: '{{ inviterName }} {{link}}' }),
    ).toEqual([]);
  });

  it('refuses an unknown placeholder, naming it', () => {
    const p = mailTemplateProblems('password_reset', { ...ok, body: '{{link}} {{password}}' });
    expect(p.join(' ')).toContain('password');
  });

  it('refuses a placeholder of another kind (inviterName in a reset mail)', () => {
    expect(
      mailTemplateProblems('password_reset', { ...ok, body: '{{link}} {{inviterName}}' }),
    ).not.toEqual([]);
    expect(
      mailTemplateProblems('invitation', { ...ok, body: '{{link}} {{userName}}' }),
    ).not.toEqual([]);
  });

  it('requires the link in the body of every kind', () => {
    for (const kind of MAIL_TEMPLATE_KINDS) {
      expect(mailTemplateProblems(kind, { subject: 'x', body: 'no link' }), kind).not.toEqual([]);
    }
  });

  it('keeps the link out of the subject (subjects are logged and shown in lists)', () => {
    expect(
      mailTemplateProblems('invitation', { subject: 'Go {{link}}', body: '{{link}}' }),
    ).not.toEqual([]);
  });

  it('refuses stray braces and code-like syntax', () => {
    for (const body of [
      '{{link}} {{',
      '{{link}} }}',
      '{{link}} {{ a.b }}',
      '{{link}} {{constructor}}',
      '{{link}} ${x}{{',
    ]) {
      expect(mailTemplateProblems('invitation', { subject: 's', body }), body).not.toEqual([]);
    }
  });

  it('refuses HTML', () => {
    for (const body of [
      '{{link}} <b>x</b>',
      '{{link}} <script>alert(1)</script>',
      '{{link}} <!-- c -->',
    ]) {
      expect(mailTemplateProblems('invitation', { subject: 's', body }), body).not.toEqual([]);
    }
    expect(
      mailTemplateProblems('invitation', { subject: 's', body: '{{link}} 1 < 2 and 3 > 2' }),
    ).toEqual([]);
  });

  it('refuses line breaks and control characters in the subject (header injection)', () => {
    for (const subject of ['a\nBcc: x@y.z', 'a\rb', 'a\u0000b', 'a\u2028b', 'a\u202Eb']) {
      expect(
        mailTemplateProblems('invitation', { subject, body: '{{link}}' }),
        JSON.stringify(subject),
      ).not.toEqual([]);
    }
  });

  it('enforces the length limits and non-empty parts', () => {
    const { subject, body } = MAIL_TEMPLATE_LIMITS;
    expect(
      mailTemplateProblems('invitation', { subject: 'a'.repeat(subject), body: '{{link}}' }),
    ).toEqual([]);
    expect(
      mailTemplateProblems('invitation', { subject: 'a'.repeat(subject + 1), body: '{{link}}' }),
    ).not.toEqual([]);
    expect(
      mailTemplateProblems('invitation', { subject: 's', body: '{{link}}' + 'a'.repeat(body) }),
    ).not.toEqual([]);
    expect(mailTemplateProblems('invitation', { subject: '  ', body: '{{link}}' })).not.toEqual([]);
    expect(mailTemplateProblems('invitation', { subject: 's', body: '' })).not.toEqual([]);
  });

  it('every built-in default passes its own validation', () => {
    for (const kind of MAIL_TEMPLATE_KINDS) {
      for (const lang of MAIL_TEMPLATE_LANGS) {
        expect(
          mailTemplateProblems(kind, MAIL_TEMPLATE_DEFAULTS[kind][lang]),
          `${kind}/${lang}`,
        ).toEqual([]);
      }
    }
  });
});

describe('renderMailTemplate', () => {
  it('fills placeholders in one pass: a value is never expanded again', () => {
    const out = renderMailTemplate('A {{orgName}} B {{link}}', {
      orgName: '{{link}}',
      link: 'https://x/y',
    });
    expect(out).toBe('A {{link}} B https://x/y');
  });

  it('does not run code, only substitutes', () => {
    expect(renderMailTemplate('{{ orgName }} ${1+1} {{link}}', { orgName: 'N', link: 'L' })).toBe(
      'N ${1+1} L',
    );
  });

  it('leaves no braces behind for a missing value', () => {
    expect(renderMailTemplate('[{{supportContact}}]', {})).toBe('[]');
  });
});

describe('phishing guards (free text must not carry a contact)', () => {
  const bad = [
    'Відкрийте https://evil.example/x',
    'HTTPS://EVIL.EXAMPLE',
    'http://evil',
    'ｈｔｔｐｓ：／／evil.example',
    'ht\u200Btps://evil.example',
    'Зайдіть на www.evil.example',
    'WWW.evil',
    'Сайт evil.example зараз',
    'Сайт Evil.COM зараз',
    'сайт клініка.укр',
    '{{orgName}}.com',
    'Пишіть boss@evil.example',
    'Пишіть boss @ x',
    'Телефон +380 44 123 45 67',
    'Телефон 0441234567',
    'Телефон (044) 123-45-67',
    'Телефон ０４４１２３４５６７',
  ];
  it.each(bad)('refuses %j in the body and in the subject', (text) => {
    expect(
      mailTemplateProblems('invitation', { subject: 's', body: `{{link}} ${text}` }),
      'body',
    ).not.toEqual([]);
    expect(
      mailTemplateProblems('invitation', { subject: text, body: '{{link}}' }),
      'subject',
    ).not.toEqual([]);
  });

  it('refuses invisible format characters', () => {
    for (const ch of ['\u200B', '\u200D', '\uFEFF', '\u00AD', '\u2060']) {
      expect(
        mailTemplateProblems('invitation', { subject: 's', body: `{{link}} a${ch}b` }),
        ch,
      ).not.toEqual([]);
      expect(
        mailTemplateProblems('invitation', { subject: `a${ch}b`, body: '{{link}}' }),
        ch,
      ).not.toEqual([]);
    }
  });

  it('still accepts ordinary sentences, short numbers and the support placeholder', () => {
    const body =
      'Дякуємо. Гарного дня! Код 123456, 2 кроки... Контакт: {{supportContact}} {{link}}';
    expect(mailTemplateProblems('password_reset', { subject: 'Тема, 12', body })).toEqual([]);
  });
});

describe('placeholders of uk and en defaults', () => {
  const used = (text: string) =>
    [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]!).sort();
  it.each(MAIL_TEMPLATE_KINDS)(
    '%s: both languages use the same placeholders, all allowed',
    (kind) => {
      const d = MAIL_TEMPLATE_DEFAULTS[kind];
      const uk = used(`${d.uk.subject} ${d.uk.body}`);
      expect(used(`${d.en.subject} ${d.en.body}`)).toEqual(uk);
      for (const name of uk) expect(MAIL_PLACEHOLDERS[kind]).toContain(name);
    },
  );
});
