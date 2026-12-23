import { apk } from './apk.js';
import { clients } from './clients.js';
import { dashboard } from './dashboard.js';
import { fieldSchemas } from './fieldSchemas.js';
import { journal } from './journal.js';
import { monitoring } from './monitoring.js';
import { partners } from './partners.js';
import { products } from './products.js';
import { screenList } from './screens.js';
import { setup } from './setup.js';
import { stepUp } from './stepUp.js';
import { kb, support } from './support.js';
import { team } from './team.js';

/** The only dictionary of the superadmin UI. No string literals in JSX. */
export const uk = {
  apk,
  clients,
  dashboard,
  fieldSchemas,
  journal,
  kb,
  monitoring,
  partners,
  products,
  screenList,
  setup,
  stepUp,
  support,
  team,
  app: {
    title: 'МедТабло',
    subtitle: 'Суперадмінка',
    documentTitle: 'МедТабло суперадмінка',
    loading: 'Завантаження…',
    retry: 'Спробувати ще раз',
  },
  sections: {
    dashboard: 'Огляд',
    clients: 'Клієнти',
    products: 'Продукти',
    schemas: 'Схеми й шаблони',
    screens: 'Екрани',
    support: 'Підтримка',
    kb: 'База знань',
    apk: 'Android',
    monitoring: 'Моніторинг',
    settings: 'Налаштування',
    team: 'Команда',
    journal: 'Журнал',
    partners: 'Партнери',
    myClients: 'Мої клієнти',
    mySales: 'Мої продажі',
  },
  roles: {
    owner: 'Власник',
    manager: 'Менеджер',
    partner: 'Партнер',
  },
  shell: {
    skipLink: 'Перейти до вмісту',
    navLabel: 'Розділи',
    logout: 'Вийти',
    logoutAll: 'Завершити всі сеанси',
    menu: 'Меню',
    logoutFailed: 'Не вдалося вийти: сеанс ще діє. Спробуйте ще раз.',
  },
  login: {
    title: 'Вхід для команди платформи',
    documentTitle: 'Вхід',
    email: 'Email',
    password: 'Пароль',
    code: 'Код із застосунку',
    codeHint: '6 цифр із застосунку двофакторної автентифікації',
    submit: 'Увійти',
    pending: 'Входимо…',
    requiredEmail: 'Введіть email',
    requiredPassword: 'Введіть пароль',
    requiredCode: 'Код складається з 6 цифр',
    invalid: 'Невірний email, пароль або код підтвердження',
    locked: 'Забагато невдалих спроб входу. Спробуйте пізніше.',
    rateLimited: 'Забагато запитів. Зачекайте хвилину.',
    unknown: 'Не вдалося увійти. Спробуйте ще раз.',
    sessionExpired: 'Сеанс завершено. Увійдіть знову.',
    clinicsLink: 'Вхід для закладів',
  },
  common: {
    forbidden: 'Недостатньо прав',
    error: 'Щось пішло не так. Спробуйте ще раз.',
    network: 'Немає зв’язку з сервером',
  },
} as const;

type Leaves<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaves<T[K], `${P}${K}.`>;
}[keyof T & string];

export type MessageKey = Leaves<typeof uk>;

/** Typed accessor: `t('login.submit')`. */
export function t(key: MessageKey): string {
  let node: unknown = uk;
  for (const part of key.split('.')) node = (node as Record<string, unknown>)[part];
  return node as string;
}
