// Built-in mail texts (uk): the default and the fallback of the editable templates (custom.ts, P2.13).
import type { Role } from '@medtablo/shared';
import type { MailMessage } from './transport.js';

export const RESET_TTL_MS = 60 * 60_000;
export const EMAIL_VERIFY_TTL_MS = 24 * 60 * 60_000;

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'власник закладу',
  admin: 'адміністратор',
  editor: 'редактор розкладу',
  viewer: 'перегляд',
};

export const ROLE_LABEL_EN: Record<Role, string> = {
  owner: 'clinic owner',
  admin: 'administrator',
  editor: 'schedule editor',
  viewer: 'view only',
};

/**
 * A value that goes into a subject or a line: no control or text-direction characters (header
 * injection, reordered text), bounded length.
 */
export const oneLine = (value: string, max = 120): string =>
  value
    .replace(/[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]+/gu, ' ')
    .trim()
    .slice(0, max);

/** A name typed by a user, in a mail of ours: a mail program must not turn it into a link. */
export const plain = (value: string): string =>
  oneLine(value)
    .replace(/:\/\//g, ': //')
    .replace(/(www)\./gi, '$1 .');

export function invitationMail(p: {
  link: string;
  clinic: string;
  role: Role;
  days: number;
  /** Name or login of the person who invites (never an address), or the platform. */
  inviter: string;
}): Omit<MailMessage, 'to'> {
  const clinic = plain(p.clinic);
  return {
    kind: 'invitation',
    subject: `Запрошення до МедТабло: ${clinic}`,
    text: [
      `${plain(p.inviter)} запрошує вас до закладу «${clinic}» у системі МедТабло з роллю: ${ROLE_LABEL[p.role]}.`,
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
  const clinic = plain(p.clinic);
  return {
    kind: 'password_reset',
    subject: `МедТабло: скидання пароля (${clinic})`,
    text: [
      `Для облікового запису «${plain(p.login)}» у закладі «${clinic}» запросили скидання пароля.`,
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
  const clinic = plain(p.clinic);
  return {
    kind: 'email_verification',
    subject: `МедТабло: підтвердіть пошту (${clinic})`,
    text: [
      `Цю адресу вказано для облікового запису «${plain(p.login)}» у закладі «${clinic}» у системі МедТабло.`,
      '',
      'Щоб підтвердити, що це ваша пошта, відкрийте посилання (діє 24 години, лише один раз):',
      p.link,
      '',
      'Якщо ви не вказували цю адресу, проігноруйте цей лист: нічого не зміниться.',
    ].join('\n'),
  };
}

/** СА-11: a person of the platform team sets the own password and authenticator. */
export function platformSetupMail(p: { link: string; name: string }): Omit<MailMessage, 'to'> {
  return {
    kind: 'platform_setup',
    subject: 'МедТабло: доступ до суперадмінки',
    text: [
      `${plain(p.name)}, для вас створено доступ до суперадмінки МедТабло.`,
      '',
      'Щоб задати пароль і прив’язати застосунок-автентифікатор, відкрийте посилання',
      '(діє 30 хвилин, лише один раз):',
      p.link,
      '',
      'Якщо ви не чекали цього листа, не відкривайте посилання й повідомте власника платформи.',
    ].join('\n'),
  };
}

export interface SupportLines {
  email?: string | undefined;
  phone?: string | undefined;
}

const accessFooter = (support: SupportLines | undefined, cabinetUrl: string | undefined) => {
  const contacts = [support?.email, support?.phone].filter(Boolean).join(', ');
  return [
    '',
    `Щоб продовжити доступ, зверніться: ${contacts || 'до адміністратора платформи МедТабло'}.`,
    ...(cabinetUrl ? [`Кабінет закладу: ${cabinetUrl}`] : []),
  ];
};

/** ДП-9: 14, 7 and 1 day before the last day of the access. Dates are ready text (ДД.ММ.РРРР). */
export function accessExpiryMail(p: {
  clinic: string;
  endsOn: string;
  daysLeft: number;
  /** The day from which the cabinet is view-only if nothing changes. */
  suspendsOn: string;
  support?: SupportLines | undefined;
  cabinetUrl?: string | undefined;
}): Omit<MailMessage, 'to'> {
  const clinic = plain(p.clinic);
  return {
    kind: 'access_expiry',
    subject: `МедТабло: доступ закладу «${clinic}» закінчується ${p.endsOn}`,
    text: [
      `Строк доступу закладу «${clinic}» до системи МедТабло закінчується ${p.endsOn} (${
        p.daysLeft > 0 ? `залишилось днів: ${p.daysLeft}` : 'сьогодні останній день'
      }).`,
      '',
      `Після цього триватиме пільговий період, а з ${p.suspendsOn} кабінет працюватиме лише для перегляду.`,
      ...accessFooter(p.support, p.cabinetUrl),
    ].join('\n'),
  };
}

const STATUS_TEXT = {
  past_due: {
    subject: 'триває пільговий період',
    lines: (ended: string, suspendsOn: string) => [
      ...(ended ? [`Строк доступу закінчився ${ended}.`] : []),
      suspendsOn && ended
        ? `Триває пільговий період: з ${suspendsOn} кабінет працюватиме лише для перегляду.`
        : 'Доступ переведено в пільговий період: кабінет поки працює повністю.',
    ],
  },
  suspended: {
    subject: 'доступ призупинено',
    lines: () => [
      'Доступ призупинено: кабінет доступний лише для перегляду.',
      'Табло показують останній збережений розклад, повітряні тривоги на них показуються.',
    ],
  },
  closed: {
    subject: 'доступ закрито',
    lines: () => [
      'Доступ закрито: кабінет доступний лише для перегляду та вивантаження даних.',
      'Табло показують «Доступ завершено».',
      'УВАГА: повітряні тривоги на табло більше не показуються.',
    ],
  },
} as const;

export type NoticeStatus = keyof typeof STATUS_TEXT;

/** ДП-9: the status of the access changed (the daily job or the platform). */
export function accessStatusMail(p: {
  clinic: string;
  status: NoticeStatus;
  endsOn: string;
  suspendsOn: string;
  /** false when the platform set the status by hand before the end date. */
  ended: boolean;
  support?: SupportLines | undefined;
  cabinetUrl?: string | undefined;
}): Omit<MailMessage, 'to'> {
  const clinic = plain(p.clinic);
  const t = STATUS_TEXT[p.status];
  return {
    kind: 'access_expiry',
    subject: `МедТабло: ${t.subject} (${clinic})`,
    text: [
      `Заклад «${clinic}», система МедТабло.`,
      '',
      ...t.lines(p.ended ? p.endsOn : '', p.suspendsOn),
      ...accessFooter(p.support, p.cabinetUrl),
    ].join('\n'),
  };
}
