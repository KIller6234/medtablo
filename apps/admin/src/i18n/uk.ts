/** Single Ukrainian dictionary of the admin UI (ADR 0003). No string literals in JSX. */
export const uk = {
  app: {
    title: 'МедТабло',
    subtitle: 'Адмін-панель',
    loading: 'Завантаження…',
  },
  tabs: {
    schedule: 'Розклад',
    floors: 'Поверхи',
    screens: 'Екрани',
    languages: 'Мови',
    alerts: 'Тривоги',
    queue: 'Черга',
    appearance: 'Вигляд',
    users: 'Користувачі',
    audit: 'Журнал',
  },
  roles: {
    admin: 'Адміністратор',
    editor: 'Редактор',
    viewer: 'Перегляд',
  },
  shell: {
    skipLink: 'Перейти до вмісту',
    navLabel: 'Розділи',
    logout: 'Вийти',
    userLabel: 'Користувач',
    loadingTab: 'Завантаження розділу…',
    menu: 'Меню',
    documentTitle: 'МедТабло',
  },
  login: {
    title: 'Вхід до адмін-панелі',
    login: 'Логін',
    password: 'Пароль',
    submit: 'Увійти',
    pending: 'Входимо…',
    sessionExpired: 'Сеанс завершився — увійдіть знову',
    invalid: 'Невірний логін або пароль',
    locked: 'Забагато невдалих спроб входу. Спробуйте пізніше.',
    rateLimited: 'Забагато запитів. Зачекайте хвилину й спробуйте ще раз.',
    unknown: 'Не вдалося увійти. Спробуйте ще раз.',
    requiredBoth: 'Введіть логін і пароль',
    requiredLogin: 'Введіть логін',
    requiredPassword: 'Введіть пароль',
  },
  common: {
    stubTitle: 'Розділ у розробці',
    stubText: 'Ця сторінка з’явиться в одному з наступних оновлень.',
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
