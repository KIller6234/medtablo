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

/** To every owner of the platform when the requisites of the seller or the payment settings change (ADR 0048). */
export function platformSettingsChangedMail(p: {
  actor: string;
  group: 'seller' | 'payment';
  keys: readonly string[];
}): Omit<MailMessage, 'to'> {
  const what = p.group === 'seller' ? 'реквізити продавця' : 'налаштування платіжного сервісу';
  return {
    kind: 'platform_notice',
    subject: `МедТабло: змінено ${what}`,
    text: [
      `У суперадмінці МедТабло змінено ${what}.`,
      `Хто: ${plain(p.actor)}.`,
      `Що: ${p.keys.map((k) => plain(k)).join(', ')}.`,
      '',
      'Самих значень у листі немає. Якщо ви цього не чекали, негайно змініть пароль і завершіть всі сеанси в суперадмінці та перевірте журнал.',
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

/** КК-5 (ADR 0046): a screen is offline for long, or is back. Built-in uk/en, not editable. */
export interface ScreenLine {
  name: string;
  /** Minutes without a heartbeat when the letter was made (offline letters only). */
  minutes?: number;
}

const LISTED_SCREENS_MAX = 20;
const minutesText = (m: number, en: boolean): string => {
  if (m < 120) return en ? `${m} min` : `${m} хв`;
  const h = Math.floor(m / 60);
  return en ? `${h} h` : `${h} год`;
};

/** A typed name in a letter from the platform: dots and the at sign become look-alikes, so it is no link. */
const lookalike = (value: string): string =>
  plain(value).replace(/\./g, '\u2024').replace(/@/g, '\uFF20');

function screenLines(screens: readonly ScreenLine[], en: boolean): string[] {
  const shown = screens.slice(0, LISTED_SCREENS_MAX).map((s) => {
    const since = s.minutes === undefined ? '' : ` (${minutesText(s.minutes, en)})`;
    const name = lookalike(s.name);
    return `- ${name}${since}`;
  });
  const more = screens.length - shown.length;
  if (more > 0) shown.push(en ? `- and ${more} more` : `- та ще ${more}`);
  return shown;
}

const screenFooter = (cabinetUrl: string | undefined, en: boolean): string[] => [
  '',
  ...(cabinetUrl ? [`${en ? 'Clinic cabinet' : 'Кабінет закладу'}: ${cabinetUrl}`] : []),
  en
    ? 'You get this letter because screen notices are on in the cabinet (the "Notices" tab).'
    : 'Ви отримуєте цей лист, бо в кабінеті ввімкнено сповіщення про екрани (вкладка «Сповіщення»).',
];

export function offlineScreensMail(p: {
  clinic: string;
  screens: readonly ScreenLine[];
  en?: boolean;
  cabinetUrl?: string | undefined;
}): Omit<MailMessage, 'to'> {
  const en = p.en === true;
  const clinic = lookalike(p.clinic);
  const n = p.screens.length;
  return {
    kind: 'screen_offline',
    subject: en
      ? `MedTablo: ${n === 1 ? 'a screen is' : `${n} screens are`} offline (${clinic})`
      : `МедТабло: ${n === 1 ? 'екран офлайн' : `екранів офлайн: ${n}`} (${clinic})`,
    text: [
      en
        ? `The screens of "${clinic}" have sent no signal for a long time:`
        : `Екрани закладу «${clinic}» давно не виходили на зв’язок:`,
      ...screenLines(p.screens, en),
      '',
      en
        ? 'Check the power, the network and the browser or the app on the device.'
        : 'Перевірте живлення, мережу та браузер чи застосунок на пристрої.',
      ...screenFooter(p.cabinetUrl, en),
    ].join('\n'),
  };
}

export function onlineScreensMail(p: {
  clinic: string;
  screens: readonly ScreenLine[];
  en?: boolean;
  cabinetUrl?: string | undefined;
}): Omit<MailMessage, 'to'> {
  const en = p.en === true;
  const clinic = lookalike(p.clinic);
  const n = p.screens.length;
  return {
    kind: 'screen_offline',
    subject: en
      ? `MedTablo: ${n === 1 ? 'a screen is' : `${n} screens are`} online again (${clinic})`
      : `МедТабло: ${n === 1 ? 'екран знову онлайн' : `екранів знову онлайн: ${n}`} (${clinic})`,
    text: [
      en ? `Online again, "${clinic}":` : `Знову на зв’язку, заклад «${clinic}»:`,
      ...screenLines(p.screens, en),
      ...screenFooter(p.cabinetUrl, en),
    ].join('\n'),
  };
}

const REPLY_STATUS = {
  in_progress: ['The request is being worked on.', 'Звернення в роботі.'],
  waiting_client: ['The team is waiting for your answer.', 'Підтримка чекає вашої відповіді.'],
  resolved: ['The request is marked as resolved.', 'Звернення позначено як вирішене.'],
} as const;

/**
 * КК-7 (ADR 0047): the platform team answered a request of the clinic. The letter only says THAT there is
 * an answer and where to read it: the text of the answer stays in the cabinet. The subject is typed by
 * a user, so it goes through `lookalike` (no link or address can come out of it). Built in, uk or en.
 */
export function supportReplyMail(p: {
  clinic: string;
  subject: string;
  status: keyof typeof REPLY_STATUS;
  en?: boolean;
  cabinetUrl?: string | undefined;
}): Omit<MailMessage, 'to'> {
  const en = p.en === true;
  const clinic = lookalike(p.clinic);
  const [textEn, textUk] = REPLY_STATUS[p.status];
  return {
    kind: 'support_reply',
    subject: en
      ? `MedTablo: an answer from support (${clinic})`
      : `МедТабло: відповідь підтримки (${clinic})`,
    text: [
      en
        ? `The MedTablo team answered a request of "${clinic}":`
        : `Команда МедТабло відповіла на звернення закладу «${clinic}»:`,
      `«${lookalike(p.subject)}»`,
      '',
      en ? textEn : textUk,
      en
        ? 'Read the answer in the cabinet, the "Support" tab.'
        : 'Відповідь дивіться в кабінеті, вкладка «Підтримка».',
      ...(p.cabinetUrl ? [`${en ? 'Clinic cabinet' : 'Кабінет закладу'}: ${p.cabinetUrl}`] : []),
      '',
      en
        ? 'You get this letter because a request was written in the cabinet of your clinic.'
        : 'Ви отримуєте цей лист, бо в кабінеті вашого закладу написано звернення до підтримки.',
    ].join('\n'),
  };
}
