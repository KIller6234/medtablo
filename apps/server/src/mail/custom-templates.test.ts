// P2.13 (ADR 0044): own mail texts of an organization. Cabinet (roles, validation, isolation, journal),
// real sending through the app (invitation, reset), fallback to the built-in text, injection.
import {
  MAIL_TEMPLATE_DEFAULTS,
  MAIL_TEMPLATE_KINDS,
  renderMailTemplate,
  type MailTemplateList,
} from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';
import { customizeMail, expiresText } from './custom.js';
import { createOrgLimiter } from './template-routes.js';
import { ConsoleTransport } from './transport.js';
import {
  EMAIL_VERIFY_TTL_MS,
  emailVerificationMail,
  invitationMail,
  passwordResetMail,
  RESET_TTL_MS,
} from './templates.js';

let k: Kit;
const URL = '/api/mail-templates';
const outbox = () => (k.app.mailTransport as ConsoleTransport).outbox;
const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const put = (kind: string, lang: string, body: object, who = 'admin') =>
  k.call('PUT', `${URL}/${kind}/${lang}`, who, body);
const FOOTER_UK = (org: string) =>
  `Лист надіслано системою МедТабло від імені закладу ${org}. Якщо ви його не чекали, проігноруйте.`;
const FOOTER_EN = (org: string) =>
  `This mail was sent by the MedTablo system on behalf of ${org}. If you did not expect it, please ignore it.`;
const tpl = { subject: 'Лист для {{orgName}}', body: 'Привіт! Відкрийте {{link}} ({{expiresIn}})' };

beforeAll(async () => {
  k = await makeKit({
    prefix: 'mtp',
    logLevel: 'info',
    app: {
      mail: { resetMinMs: 0, templateRate: { max: 1000, windowMs: 60_000 } },
      auth: {
        loginRateLimit: { max: 1000, timeWindowMs: 60_000 },
        authRateLimit: { max: 1000, timeWindowMs: 60_000 },
        resetRateLimit: { max: 1000, timeWindowMs: 60_000 },
      },
    },
  });
  await k.db.user.update({
    where: { login: 'mtp-admin' },
    data: { email: 'mtp-admin@example.org' },
  });
}, 600_000);
beforeEach(async () => {
  await k.db.mailTemplate.deleteMany({ where: orgs() });
  await k.db.invitation.deleteMany({ where: orgs() });
  await k.db.settings.deleteMany({ where: orgs() });
  await k.db.organization.update({ where: { id: k.ids.org }, data: { name: 'mtp clinic' } });
  outbox().length = 0;
});
afterAll(async () => {
  await k.db.mailTemplate.deleteMany({ where: orgs() });
  await k.db.invitation.deleteMany({ where: orgs() });
  await k.db.settings.deleteMany({ where: orgs() });
  await k.close();
});

describe('cabinet: who may', () => {
  it('admin only on every route; anonymous 401, editor and viewer 403', async () => {
    const calls = [
      ['GET', URL],
      ['PUT', `${URL}/invitation/uk`],
      ['DELETE', `${URL}/invitation/uk`],
      ['POST', `${URL}/preview`],
    ] as const;
    for (const [method, url] of calls) {
      expect((await k.call(method, url, undefined, {})).statusCode, `${method} anon`).toBe(401);
      for (const who of ['editor', 'viewer']) {
        expect((await k.call(method, url, who, {})).statusCode, `${method} ${who}`).toBe(403);
      }
    }
    expect((await k.call('GET', URL, 'admin')).statusCode).toBe(200);
  });

  it('lists every kind with the built-in texts and no own text', async () => {
    const list = (await k.call('GET', URL, 'admin')).json() as MailTemplateList;
    expect(list.items.map((i) => i.kind)).toEqual([...MAIL_TEMPLATE_KINDS]);
    for (const item of list.items) {
      expect(item.placeholders).toContain('link');
      expect(item.langs.uk.custom).toBeNull();
      expect(item.langs.en.default).toEqual(MAIL_TEMPLATE_DEFAULTS[item.kind].en);
    }
  });
});

describe('save, read, reset', () => {
  it('saves, updates in place (one row) and resets to the built-in text', async () => {
    expect((await put('password_reset', 'uk', tpl)).statusCode).toBe(200);
    expect(
      (await put('password_reset', 'uk', { ...tpl, subject: 'Інша тема {{orgName}}' })).statusCode,
    ).toBe(200);
    expect(await k.db.mailTemplate.count({ where: orgs() })).toBe(1);
    const list = (await k.call('GET', URL, 'admin')).json() as MailTemplateList;
    const reset = list.items.find((i) => i.kind === 'password_reset')!;
    expect(reset.langs.uk.custom?.subject).toBe('Інша тема {{orgName}}');
    expect(reset.langs.en.custom).toBeNull();
    expect((await k.call('DELETE', `${URL}/password_reset/uk`, 'admin')).statusCode).toBe(204);
    expect(await k.db.mailTemplate.count({ where: orgs() })).toBe(0);
  });

  it('refuses bad content with 400 and stores nothing', async () => {
    const bad: object[] = [
      { subject: 'x', body: 'no link here' },
      { subject: 'x {{link}}', body: '{{link}}' },
      { subject: 'x', body: '{{link}} {{password}}' },
      { subject: 'x', body: '{{link}} {{' },
      { subject: 'x', body: '{{link}} <script>alert(1)</script>' },
      { subject: 'a\nBcc: evil@example.org', body: '{{link}}' },
      { subject: 'a'.repeat(151), body: '{{link}}' },
      { subject: 'x', body: '{{link}}' + 'a'.repeat(5000) },
      { subject: '', body: '{{link}}' },
    ];
    for (const body of bad) {
      const res = await put('invitation', 'uk', body);
      expect(res.statusCode, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    expect(
      (await put('invitation', 'uk', { subject: 'x', body: '{{link}}', extra: 1 })).statusCode,
    ).toBe(400);
    expect(await k.db.mailTemplate.count({ where: orgs() })).toBe(0);
  });

  it('refuses an unknown kind or language', async () => {
    expect((await put('access_expiry', 'uk', tpl)).statusCode).toBe(404);
    expect((await put('invitation', 'de', tpl)).statusCode).toBe(404);
    expect((await k.call('DELETE', `${URL}/invitation/de`, 'admin')).statusCode).toBe(404);
  });

  it('the database refuses an invalid kind, language and length on its own', async () => {
    const base = { organizationId: k.ids.org, subject: 's', body: 'b', updatedBy: 'x' };
    await expect(
      k.db.mailTemplate.create({ data: { ...base, kind: 'x', lang: 'uk' } }),
    ).rejects.toThrow();
    await expect(
      k.db.mailTemplate.create({ data: { ...base, kind: 'invitation', lang: 'de' } }),
    ).rejects.toThrow();
    await expect(
      k.db.mailTemplate.create({
        data: { ...base, kind: 'invitation', lang: 'uk', subject: 'a'.repeat(151) },
      }),
    ).rejects.toThrow();
  });

  it('keeps clinics apart: another clinic neither sees nor changes my text', async () => {
    await put('invitation', 'uk', tpl);
    await put('invitation', 'uk', { subject: 'Чужа {{orgName}}', body: 'Чужий {{link}}' }, 'other');
    const mine = (await k.call('GET', URL, 'admin')).json() as MailTemplateList;
    expect(mine.items[0]!.langs.uk.custom?.subject).toBe(tpl.subject);
    expect((await k.call('DELETE', `${URL}/invitation/uk`, 'admin')).statusCode).toBe(204);
    const other = await k.db.mailTemplate.findMany({ where: { organizationId: k.ids.other } });
    expect(other).toHaveLength(1);
    expect(other[0]?.subject).toBe('Чужа {{orgName}}');
  });

  it('writes a journal row without the text of the template', async () => {
    await k.app.auditIdle();
    await purgeAuditLog(k.db, [k.ids.org, k.ids.other]);
    await put('invitation', 'uk', {
      subject: 'СЕКРЕТНА-ТЕМА {{orgName}}',
      body: 'СЕКРЕТНИЙ {{link}}',
    });
    await k.call('DELETE', `${URL}/invitation/uk`, 'admin');
    await k.app.auditIdle();
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, entity: 'mail-template' },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((r) => r.action)).toEqual(['mailtemplate.update', 'mailtemplate.reset']);
    expect(JSON.stringify(rows)).not.toContain('СЕКРЕТН');
    expect(rows[0]?.details).toMatchObject({ kind: 'invitation', lang: 'uk' });
  });
});

describe('preview', () => {
  it('renders with example data, escaping nothing into code', async () => {
    const res = await k.call('POST', `${URL}/preview`, 'admin', {
      kind: 'invitation',
      lang: 'uk',
      subject: 'Запрошення {{orgName}}',
      body: '{{inviterName}} {{link}} ${1+1}',
    });
    expect(res.statusCode).toBe(200);
    const out = res.json() as { subject: string; body: string; problems: string[] };
    expect(out.problems).toEqual([]);
    expect(out.subject).toBe('Запрошення Міська лікарня №1');
    expect(out.body).toContain('${1+1}');
    expect(out.body).toContain('https://example.com/');
  });

  it('reports problems instead of rendering', async () => {
    const res = await k.call('POST', `${URL}/preview`, 'admin', {
      kind: 'invitation',
      lang: 'en',
      subject: 'x',
      body: 'no link',
    });
    const out = res.json() as { subject: string; body: string; problems: string[] };
    expect(out.problems.length).toBeGreaterThan(0);
    expect(out.body).toBe('');
  });
});

describe('sending', () => {
  const invite = (email: string) =>
    k.call('POST', '/api/invitations', 'admin', { email, role: 'viewer' });

  it('without an own text the built-in mail goes out unchanged', async () => {
    expect((await invite('plain@example.org')).statusCode).toBe(201);
    expect(outbox().at(-1)?.subject).toBe('Запрошення до МедТабло: mtp clinic');
  });

  it('an own invitation text is sent, with the real link and clinic name', async () => {
    await put('invitation', 'uk', {
      subject: 'Вас кличе {{orgName}}',
      body: 'Роль: {{roleName}}. Хто: {{inviterName}}. Діє {{expiresIn}}.\n{{link}}',
    });
    expect((await invite('custom@example.org')).statusCode).toBe(201);
    const mail = outbox().at(-1)!;
    expect(mail.kind).toBe('invitation');
    expect(mail.to).toBe('custom@example.org');
    expect(mail.subject).toBe('Вас кличе mtp clinic');
    expect(mail.text).toContain('Роль: перегляд.');
    expect(mail.text).toMatch(/Діє 7 діб\.\n.*\/invite#token=[A-Za-z0-9_-]+/);
    expect(mail.text.endsWith(`\n\n${FOOTER_UK('mtp clinic')}`)).toBe(true);
  });

  it('an own password reset text is sent', async () => {
    await put('password_reset', 'uk', {
      subject: 'Пароль {{userName}}',
      body: 'Скидання для {{userName}} у {{orgName}}: {{link}} ({{expiresIn}})',
    });
    const res = await k.app.inject({
      method: 'POST',
      url: '/api/auth/password-reset/request',
      payload: { identifier: 'mtp-admin' },
      headers: { origin: ORIGIN },
    });
    expect(res.statusCode).toBe(202);
    await k.app.recovery.idle();
    const mail = outbox().at(-1)!;
    expect(mail.kind).toBe('password_reset');
    expect(mail.subject).toBe('Пароль mtp-admin');
    expect(mail.text).toMatch(
      /^Скидання для mtp-admin у mtp clinic: .*\/reset-password#token=.+ \(1 годину\)\n\n/,
    );
    expect(mail.text.endsWith(FOOTER_UK('mtp clinic'))).toBe(true);
  });

  it('uses the en text when the clinic works in English first, and uk built-in when en is absent', async () => {
    await put('invitation', 'en', { subject: 'Join {{orgName}}', body: 'Your link: {{link}}' });
    await k.db.settings.create({
      data: {
        organizationId: k.ids.org,
        langRotation: { langs: ['en', 'uk'], seconds: 15 },
        alerts: {},
        queue: {},
      },
    });
    await invite('en@example.org');
    expect(outbox().at(-1)?.subject).toBe('Join mtp clinic');
    expect(outbox().at(-1)?.text.endsWith(FOOTER_EN('mtp clinic'))).toBe(true);
    await k.call('DELETE', `${URL}/invitation/en`, 'admin');
    await invite('en2@example.org');
    // No own text at all: the built-in mail, unchanged and without the footer.
    expect(outbox().at(-1)?.subject).toBe('Запрошення до МедТабло: mtp clinic');
    expect(outbox().at(-1)?.text).not.toContain('Лист надіслано системою');
    // English asked, only the clinic's own Ukrainian text exists: it is used, with Ukrainian values.
    await put('invitation', 'uk', {
      subject: 'Наш {{orgName}}',
      body: 'Діє {{expiresIn}} {{link}}',
    });
    await invite('en3@example.org');
    expect(outbox().at(-1)?.subject).toBe('Наш mtp clinic');
    expect(outbox().at(-1)?.text).toContain('Діє 7 діб');
    expect(outbox().at(-1)?.text.endsWith(FOOTER_UK('mtp clinic'))).toBe(true);
  });

  it('a clinic name cannot inject a line, a placeholder or a tag', async () => {
    await k.db.organization.update({
      where: { id: k.ids.org },
      data: { name: 'Evil\r\nBcc: x@y.z {{link}} <b>x</b> https://evil.example' },
    });
    await put('invitation', 'uk', { subject: 'Лист {{orgName}}', body: '«{{orgName}}» {{link}}' });
    await invite('inj@example.org');
    const mail = outbox().at(-1)!;
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.subject).not.toContain('{{');
    expect(mail.text.match(/#token=/g)).toHaveLength(1);
    expect(mail.text).not.toContain('<b>');
    expect(mail.text).not.toContain('://evil');
  });

  it('another clinic never gets my text', async () => {
    await put('password_reset', 'uk', { subject: 'МІЙ {{orgName}}', body: 'МІЙ {{link}}' });
    await k.db.user.update({
      where: { login: 'mtp-other' },
      data: { email: 'mtp-other@example.org' },
    });
    await k.app.inject({
      method: 'POST',
      url: '/api/auth/password-reset/request',
      payload: { identifier: 'mtp-other' },
      headers: { origin: ORIGIN },
    });
    await k.app.recovery.idle();
    expect(outbox().at(-1)?.subject).toBe('МедТабло: скидання пароля (mtp other)');
  });
});

describe('customizeMail', () => {
  const vars = { orgName: 'Лікарня', userName: 'lg', link: 'https://x.test/p#token=T' };
  const cfg = { supportEmail: undefined, supportPhone: undefined };

  it('the built-in uk defaults render to the same text as the code-built mails', () => {
    const inv = renderMailTemplate(MAIL_TEMPLATE_DEFAULTS.invitation.uk.body, {
      inviterName: 'Адмін',
      orgName: 'Лікарня',
      roleName: 'адміністратор',
      expiresIn: expiresText('uk', 7 * 86_400_000),
      link: vars.link,
    });
    expect(inv).toBe(
      invitationMail({
        link: vars.link,
        clinic: 'Лікарня',
        role: 'admin',
        days: 7,
        inviter: 'Адмін',
      }).text,
    );
    const rs = { orgName: 'Лікарня', userName: 'lg', link: vars.link };
    expect(
      renderMailTemplate(MAIL_TEMPLATE_DEFAULTS.password_reset.uk.body, {
        ...rs,
        expiresIn: expiresText('uk', RESET_TTL_MS),
      }),
    ).toBe(passwordResetMail({ link: vars.link, login: 'lg', clinic: 'Лікарня' }).text);
    expect(
      renderMailTemplate(MAIL_TEMPLATE_DEFAULTS.email_verification.uk.body, {
        ...rs,
        expiresIn: expiresText('uk', EMAIL_VERIFY_TTL_MS),
      }),
    ).toBe(emailVerificationMail({ link: vars.link, login: 'lg', clinic: 'Лікарня' }).text);
  });

  it('falls back to the built-in mail when the stored text is invalid or the lookup fails', async () => {
    const base = emailVerificationMail({ link: vars.link, login: 'lg', clinic: 'Лікарня' });
    await k.db.mailTemplate.create({
      data: {
        organizationId: k.ids.org,
        kind: 'email_verification',
        lang: 'uk',
        subject: 's',
        body: 'no link',
        updatedBy: 'x',
      },
    });
    const ask = (db: typeof k.db) =>
      customizeMail(db, cfg, {
        organizationId: k.ids.org,
        kind: 'email_verification',
        base,
        vars: { ...vars, ttlMs: 1 },
      });
    expect(await ask(k.db)).toEqual(base);
    const broken = {
      $transaction: () => Promise.reject(new Error('down')),
    } as unknown as typeof k.db;
    expect(await ask(broken)).toEqual(base);
  });

  it('puts the support contact of the platform in {{supportContact}}', async () => {
    await k.db.mailTemplate.create({
      data: {
        organizationId: k.ids.org,
        kind: 'email_verification',
        lang: 'uk',
        subject: 'S',
        body: '{{link}} {{supportContact}}',
        updatedBy: 'x',
      },
    });
    const base = emailVerificationMail({ link: vars.link, login: 'lg', clinic: 'Лікарня' });
    const out = await customizeMail(
      k.db,
      { supportEmail: 'help@example.org', supportPhone: '+380 44 000 00 00' },
      { organizationId: k.ids.org, kind: 'email_verification', base, vars: { ...vars, ttlMs: 1 } },
    );
    expect(out.text).toBe(
      `${vars.link} help@example.org, +380 44 000 00 00\n\n${FOOTER_UK('Лікарня')}`,
    );
    expect(out.kind).toBe('email_verification');
  });
});

describe('phishing and footer', () => {
  it('refuses a template with a foreign contact, nothing is stored', async () => {
    for (const body of [
      '{{link}} https://evil.example',
      '{{link}} evil.example',
      '{{link}} a@b.c',
      '{{link}} +380441234567',
    ]) {
      expect((await put('invitation', 'uk', { subject: 's', body })).statusCode, body).toBe(400);
    }
    expect(await k.db.mailTemplate.count({ where: orgs() })).toBe(0);
  });

  it('a login with dots or an at sign never becomes a link or an address', async () => {
    k.clock.advance(3_600_000);
    await put('password_reset', 'uk', { subject: 'S {{userName}}', body: '{{userName}} {{link}}' });
    await k.db.user.update({ where: { login: 'mtp-admin' }, data: { login: 'boss.evil.example' } });
    try {
      await k.app.inject({
        method: 'POST',
        url: '/api/auth/password-reset/request',
        payload: { identifier: 'mtp-admin@example.org' },
        headers: { origin: ORIGIN },
      });
      await k.app.recovery.idle();
      const mail = outbox().at(-1)!;
      expect(mail.subject).not.toContain('boss.evil');
      expect(mail.text.split('\n')[0]).not.toMatch(/\w\.\w/);
    } finally {
      await k.db.user.update({
        where: { login: 'boss.evil.example' },
        data: { login: 'mtp-admin' },
      });
    }
  });

  it('writes the footer in the language of the used text, with the clinic name', async () => {
    const base = emailVerificationMail({
      link: 'https://x.test/p#token=T',
      login: 'lg',
      clinic: 'К',
    });
    await k.db.mailTemplate.create({
      data: {
        organizationId: k.ids.org,
        kind: 'email_verification',
        lang: 'uk',
        subject: 'S',
        body: '{{link}}',
        updatedBy: 'x',
      },
    });
    const out = await customizeMail(
      k.db,
      {},
      {
        organizationId: k.ids.org,
        kind: 'email_verification',
        base,
        vars: {
          orgName: 'Evil <b>{{x}}</b>',
          userName: 'lg',
          link: 'https://x.test/p#token=T',
          ttlMs: 1,
        },
      },
    );
    expect(out.text).toBe(`https://x.test/p#token=T\n\n${FOOTER_UK('Evil bx/b')}`);
  });

  it('the English text of an invitation from the platform names the platform in English', async () => {
    await k.db.settings.create({
      data: {
        organizationId: k.ids.org,
        langRotation: { langs: ['en'], seconds: 15 },
        alerts: {},
        queue: {},
      },
    });
    await k.db.mailTemplate.create({
      data: {
        organizationId: k.ids.org,
        kind: 'invitation',
        lang: 'en',
        subject: 'S',
        body: '{{inviterName}} {{link}}',
        updatedBy: 'x',
      },
    });
    const base = invitationMail({
      link: 'L',
      clinic: 'К',
      role: 'owner',
      days: 7,
      inviter: 'Адміністрація',
    });
    const out = await customizeMail(
      k.db,
      {},
      {
        organizationId: k.ids.org,
        kind: 'invitation',
        base,
        vars: {
          orgName: 'К',
          inviterName: 'Адміністрація',
          inviterNameEn: 'MedTablo platform',
          role: 'owner',
          link: 'L',
          ttlMs: 1,
        },
      },
    );
    expect(out.text.startsWith('MedTablo platform L')).toBe(true);
  });

  it('logs a failed lookup without the text of the mail', async () => {
    const warns: unknown[] = [];
    const base = emailVerificationMail({ link: 'SECRET-LINK', login: 'lg', clinic: 'К' });
    const broken = {
      $extends: () => {
        throw new Error('down');
      },
    } as unknown as typeof k.db;
    const out = await customizeMail(
      broken,
      {},
      {
        organizationId: k.ids.org,
        kind: 'email_verification',
        base,
        vars: { orgName: 'К', link: 'SECRET-LINK', ttlMs: 1 },
        log: { warn: (o: unknown) => warns.push(o) },
      },
    );
    expect(out).toEqual(base);
    expect(warns).toHaveLength(1);
    expect(JSON.stringify(warns)).not.toContain('SECRET-LINK');
  });
});

describe('expiresText', () => {
  const H = 3_600_000;
  it('en: singular and plural, hours below 48 h', () => {
    expect(expiresText('en', H)).toBe('1 hour');
    expect(expiresText('en', 24 * H)).toBe('24 hours');
    expect(expiresText('en', 48 * H)).toBe('2 days');
    expect(expiresText('en', 7 * 24 * H)).toBe('7 days');
    expect(expiresText('en', 30 * 60_000)).toBe('30 minutes');
    expect(expiresText('en', 60_000)).toBe('1 minute');
  });
  it('uk: plural of hours 1, 2, 5, 11, 21 and of days', () => {
    const h = (n: number) => expiresText('uk', n * H);
    expect(h(1)).toBe('1 годину');
    expect(h(2)).toBe('2 години');
    expect(h(5)).toBe('5 годин');
    expect(h(11)).toBe('11 годин');
    expect(h(21)).toBe('21 годину');
    expect(h(24)).toBe('24 години');
    expect(h(48)).toBe('2 доби');
    expect(h(7 * 24)).toBe('7 діб');
    expect(h(21 * 24)).toBe('21 добу');
    expect(h(11 * 24)).toBe('11 діб');
    expect(expiresText('uk', 5 * 60_000)).toBe('5 хвилин');
  });
});

describe('rate limit of the template routes', () => {
  it('counts per clinic, not per user, and the window runs out', () => {
    let now = 0;
    const limit = createOrgLimiter({ max: 2, windowMs: 1000 }, () => now);
    limit('a');
    limit('a');
    expect(() => limit('a')).toThrow();
    expect(() => limit('b')).not.toThrow();
    now = 1001;
    expect(() => limit('a')).not.toThrow();
  });

  it('answers 429 for writes and previews of a clinic over the limit', async () => {
    const small = await makeKit({
      prefix: 'mtr',
      app: { mail: { templateRate: { max: 2, windowMs: 60_000 } } },
    });
    try {
      const body = { kind: 'invitation', lang: 'uk', subject: 's', body: '{{link}}' };
      const codes: number[] = [];
      for (let i = 0; i < 3; i++) {
        codes.push((await small.call('POST', `${URL}/preview`, 'admin', body)).statusCode);
      }
      expect(codes).toEqual([200, 200, 429]);
      expect((await small.call('GET', URL, 'admin')).statusCode).toBe(200);
    } finally {
      await small.close();
    }
  });
});
