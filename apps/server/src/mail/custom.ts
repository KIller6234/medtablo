// Own mail texts of an organization (P2.13, ADR 0044). The built-in text of templates.ts is the
// default and the fallback: a missing, invalid or unreadable own text never stops a mail.
import {
  mailTemplateProblems,
  renderMailTemplate,
  type MailTemplateKind,
  type MailTemplateLang,
  type Role,
} from '@medtablo/shared';
import type { PrismaClient } from '../db.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import type { MailMessage } from './transport.js';
import { oneLine, plain, ROLE_LABEL, ROLE_LABEL_EN } from './templates.js';

export interface MailSupport {
  supportEmail?: string | undefined;
  supportPhone?: string | undefined;
}

export interface MailVars {
  orgName: string;
  link: string;
  /** How long the link works. */
  ttlMs: number;
  userName?: string;
  inviterName?: string;
  /** The inviter in English when the mail is English (a name of the platform is not a person's name). */
  inviterNameEn?: string;
  role?: Role;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SUBJECT_CAP = 250;

/** Added by the server to EVERY mail with an own text; not editable, not counted in the limit. */
const footer = (lang: MailTemplateLang, orgName: string): string =>
  lang === 'en'
    ? `This mail was sent by the MedTablo system on behalf of ${orgName}. If you did not expect it, please ignore it.`
    : `Лист надіслано системою МедТабло від імені закладу ${orgName}. Якщо ви його не чекали, проігноруйте.`;

function uaPlural(n: number, forms: readonly [string, string, string]): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return forms[0];
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return forms[1];
  return forms[2];
}

/** "1 годину", "24 години", "7 діб" / "1 hour", "7 days". */
export function expiresText(lang: MailTemplateLang, ms: number): string {
  // Below 48 hours the built-in mails speak of hours ("24 години"); days only from two days.
  if (ms >= 2 * DAY && ms % DAY === 0) {
    const n = ms / DAY;
    return lang === 'en'
      ? `${n} ${n === 1 ? 'day' : 'days'}`
      : `${n} ${uaPlural(n, ['добу', 'доби', 'діб'])}`;
  }
  if (ms >= HOUR) {
    const n = Math.round(ms / HOUR);
    return lang === 'en'
      ? `${n} ${n === 1 ? 'hour' : 'hours'}`
      : `${n} ${uaPlural(n, ['годину', 'години', 'годин'])}`;
  }
  const n = Math.max(1, Math.round(ms / 60_000));
  return lang === 'en'
    ? `${n} ${n === 1 ? 'minute' : 'minutes'}`
    : `${n} ${uaPlural(n, ['хвилину', 'хвилини', 'хвилин'])}`;
}

/** Contact of the platform support; empty when none is configured. */
const supportContact = (c: MailSupport): string =>
  [c.supportEmail, c.supportPhone].filter(Boolean).join(', ');

/** Values for the placeholders: names are plain one-liners, nothing a mail program turns into a tag or a link. */
export function placeholderValues(
  lang: MailTemplateLang,
  v: MailVars,
  support: MailSupport,
): Record<string, string> {
  const safe = (s: string) => plain(s).replace(/[<>{}]/g, '');
  // A login or a name of a person may look like a domain or an address: the dots and the at sign are
  // replaced by look-alikes that no mail program makes a link of.
  const person = (s: string) => safe(s).replace(/\./g, '\u2024').replace(/@/g, '\uFF20');
  const inviter = lang === 'en' ? (v.inviterNameEn ?? v.inviterName) : v.inviterName;
  return {
    orgName: safe(v.orgName),
    userName: person(v.userName ?? ''),
    inviterName: person(inviter ?? ''),
    roleName: v.role ? (lang === 'en' ? ROLE_LABEL_EN : ROLE_LABEL)[v.role] : '',
    link: v.link,
    expiresIn: expiresText(lang, v.ttlMs),
    supportContact: safe(oneLine(supportContact(support), 200)),
  };
}

/** The language of the mail: the first language of the board of the clinic if it is English, else uk. */
const languageOf = (langRotation: unknown): MailTemplateLang => {
  const langs = (langRotation as { langs?: unknown } | null)?.langs;
  return Array.isArray(langs) && langs[0] === 'en' ? 'en' : 'uk';
};

export interface CustomizeInput {
  organizationId: string;
  kind: MailTemplateKind;
  /** The built-in mail: returned as is when the clinic has no valid own text in the language. */
  base: Omit<MailMessage, 'to'>;
  vars: MailVars;
  /** Where a failed lookup is reported (never the text of the mail). */
  log?: { warn: (obj: object, msg: string) => void };
}

export async function customizeMail(
  db: PrismaClient,
  support: MailSupport,
  input: CustomizeInput,
): Promise<Omit<MailMessage, 'to'>> {
  try {
    const scoped = forOrganization(db, input.organizationId, NOOP_HOOKS);
    const settings = await scoped.settings.findFirst({ select: { langRotation: true } });
    const wanted = languageOf(settings?.langRotation);
    // The text of the language of the clinic; failing that its own Ukrainian text; failing that the
    // built-in mail (ADR 0044).
    const rows = await scoped.mailTemplate.findMany({
      where: { kind: input.kind, lang: { in: ['uk', wanted] } },
      select: { lang: true, subject: true, body: true },
    });
    const row = rows.find((r) => r.lang === wanted) ?? rows.find((r) => r.lang === 'uk');
    if (!row) return input.base;
    // Checked again: a row written by hand or by an older rule must not reach a recipient.
    if (mailTemplateProblems(input.kind, row).length > 0) return input.base;
    const lang: MailTemplateLang = row.lang === 'en' ? 'en' : 'uk';
    const values = placeholderValues(lang, input.vars, support);
    return {
      ...input.base,
      subject: oneLine(renderMailTemplate(row.subject, values), SUBJECT_CAP),
      text: `${renderMailTemplate(row.body, values)}\n\n${footer(lang, values.orgName ?? '')}`,
    };
  } catch (err) {
    input.log?.warn(
      { kind: input.kind, err: { name: (err as Error).name } },
      'own mail text not used: the built-in mail is sent',
    );
    return input.base;
  }
}
