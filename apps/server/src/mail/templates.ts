// Mail texts (uk). Editable templates with placeholders come later (P2.13).
import type { Role } from '@medtablo/shared';
import type { MailMessage } from './transport.js';

export const RESET_TTL_MS = 60 * 60_000;
export const EMAIL_VERIFY_TTL_MS = 24 * 60 * 60_000;

const ROLE_LABEL: Record<Role, string> = {
  owner: 'власник закладу',
  admin: 'адміністратор',
  editor: 'редактор розкладу',
  viewer: 'перегляд',
};

/** A value that goes into a subject or a line: no line breaks (header injection), bounded length. */
export const oneLine = (value: string, max = 120): string =>
  value
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .trim()
    .slice(0, max);

export function invitationMail(p: {
  link: string;
  clinic: string;
  role: Role;
  days: number;
  /** Name or login of the person who invites (never an address), or the platform. */
  inviter: string;
}): Omit<MailMessage, 'to'> {
  const clinic = oneLine(p.clinic);
  return {
    kind: 'invitation',
    subject: `Запрошення до МедТабло: ${clinic}`,
    text: [
      `${oneLine(p.inviter)} запрошує вас до закладу «${clinic}» у системі МедТабло з роллю: ${ROLE_LABEL[p.role]}.`,
      '',
      `Щоб створити обліковий запис, відкрийте посилання (діє ${p.days} діб, лише один раз):`,
      p.link,
      '',
      'Якщо ви не чекали цього листа, просто проігноруйте його.',
    ].join('\n'),
  };
}

export function passwordResetMail(p: {
  link: string;
  login: string;
  clinic: string;
}): Omit<MailMessage, 'to'> {
  const clinic = oneLine(p.clinic);
  return {
    kind: 'password_reset',
    subject: `МедТабло: скидання пароля (${clinic})`,
    text: [
      `Для облікового запису «${oneLine(p.login)}» у закладі «${clinic}» запросили скидання пароля.`,
      '',
      `Щоб задати новий пароль, відкрийте посилання (діє 1 годину, лише один раз):`,
      p.link,
      '',
      'Якщо ви не просили скидання, проігноруйте цей лист: пароль не зміниться.',
    ].join('\n'),
  };
}

export function emailVerificationMail(p: {
  link: string;
  login: string;
  clinic: string;
}): Omit<MailMessage, 'to'> {
  const clinic = oneLine(p.clinic);
  return {
    kind: 'email_verification',
    subject: `МедТабло: підтвердіть пошту (${clinic})`,
    text: [
      `Цю адресу вказано для облікового запису «${oneLine(p.login)}» у закладі «${clinic}» у системі МедТабло.`,
      '',
      'Щоб підтвердити, що це ваша пошта, відкрийте посилання (діє 24 години, лише один раз):',
      p.link,
      '',
      'Якщо ви не вказували цю адресу, проігноруйте цей лист: нічого не зміниться.',
    ].join('\n'),
  };
}
