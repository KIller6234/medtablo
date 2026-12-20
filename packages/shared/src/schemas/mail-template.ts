// Editable mail templates of an organization (P2.13, ADR 0044). Pure and shared: the server validates
// and renders with it, the cabinet shows the defaults and the list of placeholders.
import { z } from 'zod';

export const MAIL_TEMPLATE_KINDS = ['invitation', 'password_reset', 'email_verification'] as const;
export type MailTemplateKind = (typeof MAIL_TEMPLATE_KINDS)[number];
export const MAIL_TEMPLATE_LANGS = ['uk', 'en'] as const;
export type MailTemplateLang = (typeof MAIL_TEMPLATE_LANGS)[number];

export const MAIL_TEMPLATE_LIMITS = { subject: 150, body: 5000 } as const;

/** The whitelist: the only names a template may use, per kind. */
export const MAIL_PLACEHOLDERS: Readonly<Record<MailTemplateKind, readonly string[]>> = {
  invitation: ['orgName', 'inviterName', 'roleName', 'link', 'expiresIn', 'supportContact'],
  password_reset: ['orgName', 'userName', 'link', 'expiresIn', 'supportContact'],
  email_verification: ['orgName', 'userName', 'link', 'expiresIn', 'supportContact'],
};

/** Without these the mail is useless; the one-time link must never be in the subject. */
export const MAIL_REQUIRED: readonly string[] = ['link'];
export const MAIL_SUBJECT_FORBIDDEN: readonly string[] = ['link'];

export const mailTemplateKindSchema = z.enum(MAIL_TEMPLATE_KINDS);
export const mailTemplateLangSchema = z.enum(MAIL_TEMPLATE_LANGS);

/** Shape only; `mailTemplateProblems` checks the content per kind. */
export const mailTemplateInputSchema = z.strictObject({
  subject: z.string().max(MAIL_TEMPLATE_LIMITS.subject * 2),
  body: z.string().max(MAIL_TEMPLATE_LIMITS.body * 2),
});
export type MailTemplateInput = z.infer<typeof mailTemplateInputSchema>;

export const mailTemplatePreviewSchema = mailTemplateInputSchema.extend({
  kind: mailTemplateKindSchema,
  lang: mailTemplateLangSchema,
});

const mailTextSchema = z.object({ subject: z.string(), body: z.string() });
const mailLangEntrySchema = z.object({
  default: mailTextSchema,
  custom: mailTextSchema.extend({ updatedAt: z.string() }).nullable(),
});
export const mailTemplateListSchema = z.object({
  limits: z.object({ subject: z.number(), body: z.number() }),
  items: z.array(
    z.object({
      kind: mailTemplateKindSchema,
      placeholders: z.array(z.string()),
      langs: z.object({ uk: mailLangEntrySchema, en: mailLangEntrySchema }),
    }),
  ),
});
export type MailTemplateList = z.infer<typeof mailTemplateListSchema>;
export const mailTemplatePreviewResultSchema = mailTextSchema.extend({
  /** Why the text cannot be saved; then subject and body are empty. */
  problems: z.array(z.string()),
});
export type MailTemplatePreview = z.infer<typeof mailTemplatePreviewResultSchema>;

// Control and text-direction characters: header injection and reordered text.
const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029\u202A-\u202E\u2066-\u2069]/u;
const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;
const NAME = /^[A-Za-z]+$/;
// An opening of a tag, a closing tag or a comment: no user HTML in a mail of ours.
const HTML = /<\s*[A-Za-z!/?]/;

/**
 * Free text is a way to put a foreign contact into a mail that comes from the platform (phishing):
 * no address, domain, e-mail or phone in it. The contact of the platform goes in through
 * {{supportContact}} only. Placeholders count as letters (`{{orgName}}.com` is a domain);
 * width forms are folded (NFKC) before looking.
 */
const CONTACT: readonly [RegExp, string][] = [
  [/https?\s*:|:\s*\/\//, 'адреси сайтів (http://, https://)'],
  [/www\s*\./, 'адреси сайтів (www.)'],
  [/[\p{L}\p{N}-]\.\p{L}{2,}/u, 'назви сайтів (на кшталт name.com)'],
  [/@|＠/, 'адреси пошти (@)'],
  [/\p{Nd}(?:[\s\-().]*\p{Nd}){6,}/u, 'номери телефонів (7 і більше цифр)'],
];

function contactProblems(text: string, where: string): string[] {
  const folded = text.replace(PLACEHOLDER, 'x').normalize('NFKC').toLowerCase();
  return CONTACT.filter(([re]) => re.test(folded)).map(
    ([, what]) =>
      `${where}: не можна вказувати ${what}; контакт підтримки додається підстановником {{supportContact}}`,
  );
}

function placeholdersProblems(
  text: string,
  allowed: readonly string[],
  where: string,
): { problems: string[]; used: Set<string> } {
  const problems: string[] = [];
  const used = new Set<string>();
  for (const m of text.matchAll(PLACEHOLDER)) {
    const name = (m[1] ?? '').trim();
    if (!NAME.test(name) || !allowed.includes(name)) {
      problems.push(`${where}: невідомий підстановник «${(m[1] ?? '').trim().slice(0, 30)}»`);
    } else used.add(name);
  }
  if (/\{\{|\}\}/.test(text.replace(PLACEHOLDER, ''))) {
    problems.push(`${where}: незакриті дужки «{{» або «}}»`);
  }
  return { problems, used };
}

/** Human-readable (uk) reasons a template cannot be saved; empty = valid. */
export function mailTemplateProblems(kind: MailTemplateKind, t: MailTemplateInput): string[] {
  const allowed = MAIL_PLACEHOLDERS[kind];
  const out: string[] = [];
  const subject = t.subject;
  const body = t.body;
  if (subject.trim() === '') out.push('Тема не може бути порожньою');
  if (subject.length > MAIL_TEMPLATE_LIMITS.subject) {
    out.push(`Тема довша за ${MAIL_TEMPLATE_LIMITS.subject} символів`);
  }
  if (CONTROL.test(subject)) out.push('Тема має бути в один рядок, без службових символів');
  if (HTML.test(subject)) out.push('Тема: HTML не підтримується');
  if (body.trim() === '') out.push('Текст листа не може бути порожнім');
  if (body.length > MAIL_TEMPLATE_LIMITS.body) {
    out.push(`Текст довший за ${MAIL_TEMPLATE_LIMITS.body} символів`);
  }
  // Tabs and line breaks are fine in the body; the rest of the control characters are not.
  if (CONTROL.test(body.replace(/[\n\r\t]/g, ''))) {
    out.push('Текст містить службові символи');
  }
  if (HTML.test(body)) out.push('Текст: HTML не підтримується, лише простий текст');
  out.push(...contactProblems(subject, 'Тема'), ...contactProblems(body, 'Текст'));
  const s = placeholdersProblems(
    subject,
    allowed.filter((n) => !MAIL_SUBJECT_FORBIDDEN.includes(n)),
    'Тема',
  );
  const b = placeholdersProblems(body, allowed, 'Текст');
  out.push(...s.problems, ...b.problems);
  for (const name of MAIL_REQUIRED) {
    if (!b.used.has(name)) out.push(`У тексті обов’язковий підстановник {{${name}}}`);
  }
  return out;
}

/**
 * Single-pass substitution: a value is never searched for placeholders again, nothing is evaluated.
 * An unknown or missing name becomes empty.
 */
export function renderMailTemplate(text: string, vars: Readonly<Record<string, string>>): string {
  return text.replace(PLACEHOLDER, (_m, raw: string) => vars[raw.trim()] ?? '');
}

/** The built-in texts as templates; the same words the platform sends without an own template. */
export const MAIL_TEMPLATE_DEFAULTS: Readonly<
  Record<MailTemplateKind, Readonly<Record<MailTemplateLang, { subject: string; body: string }>>>
> = {
  invitation: {
    uk: {
      subject: 'Запрошення до МедТабло: {{orgName}}',
      body: [
        '{{inviterName}} запрошує вас до закладу «{{orgName}}» у системі МедТабло з роллю: {{roleName}}.',
        '',
        'Щоб створити обліковий запис, відкрийте посилання (діє {{expiresIn}}, лише один раз):',
        '{{link}}',
        '',
        'Якщо ви не чекали цього листа, просто проігноруйте його.',
      ].join('\n'),
    },
    en: {
      subject: 'Invitation to MedTablo: {{orgName}}',
      body: [
        '{{inviterName}} invites you to «{{orgName}}» in MedTablo with the role: {{roleName}}.',
        '',
        'To create your account, open the link (valid for {{expiresIn}}, works once):',
        '{{link}}',
        '',
        'If you did not expect this mail, just ignore it.',
      ].join('\n'),
    },
  },
  password_reset: {
    uk: {
      subject: 'МедТабло: скидання пароля ({{orgName}})',
      body: [
        'Для облікового запису «{{userName}}» у закладі «{{orgName}}» запросили скидання пароля.',
        '',
        'Щоб задати новий пароль, відкрийте посилання (діє {{expiresIn}}, лише один раз):',
        '{{link}}',
        '',
        'Якщо ви не просили скидання, проігноруйте цей лист: пароль не зміниться.',
      ].join('\n'),
    },
    en: {
      subject: 'MedTablo: password reset ({{orgName}})',
      body: [
        'A password reset was requested for the account «{{userName}}» of «{{orgName}}».',
        '',
        'To set a new password, open the link (valid for {{expiresIn}}, works once):',
        '{{link}}',
        '',
        'If you did not ask for it, ignore this mail: the password stays the same.',
      ].join('\n'),
    },
  },
  email_verification: {
    uk: {
      subject: 'МедТабло: підтвердіть пошту ({{orgName}})',
      body: [
        'Цю адресу вказано для облікового запису «{{userName}}» у закладі «{{orgName}}» у системі МедТабло.',
        '',
        'Щоб підтвердити, що це ваша пошта, відкрийте посилання (діє {{expiresIn}}, лише один раз):',
        '{{link}}',
        '',
        'Якщо ви не вказували цю адресу, проігноруйте цей лист: нічого не зміниться.',
      ].join('\n'),
    },
    en: {
      subject: 'MedTablo: confirm your e-mail ({{orgName}})',
      body: [
        'This address was given for the account «{{userName}}» of «{{orgName}}» in MedTablo.',
        '',
        'To confirm it is yours, open the link (valid for {{expiresIn}}, works once):',
        '{{link}}',
        '',
        'If you did not give this address, ignore this mail: nothing will change.',
      ].join('\n'),
    },
  },
};

/** Example values of the preview: nothing real, the link is obviously a sample. */
export const MAIL_PREVIEW_VARS: Readonly<Record<MailTemplateLang, Record<string, string>>> = {
  uk: {
    orgName: 'Міська лікарня №1',
    inviterName: 'Олена Коваленко',
    userName: 'o.kovalenko',
    roleName: 'редактор розкладу',
    link: 'https://example.com/organization/invite#token=ПРИКЛАД',
    expiresIn: '7 діб',
    supportContact: 'support@example.com',
  },
  en: {
    orgName: 'City Hospital No. 1',
    inviterName: 'Olena Kovalenko',
    userName: 'o.kovalenko',
    roleName: 'schedule editor',
    link: 'https://example.com/organization/invite#token=SAMPLE',
    expiresIn: '7 days',
    supportContact: 'support@example.com',
  },
};
