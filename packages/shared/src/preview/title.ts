// Texts the player entry needs before the preview chunk is there (the tab title, the load error): small and apart
// from the banner texts, which belong to the lazy chunk (ADR 0055).
/** The names of the templates in the tab title of a preview: Ukrainian, as the cabinet that opened it. */
const PREVIEW_TITLE_NAME = {
  medical: 'Лікарі (МедТабло)',
  education: 'Розклад занять (освіта)',
  sport: 'Тренування (спорт)',
  culture: 'Афіша (культура)',
  transport: 'Відправлення (транспорт)',
} as const;

/** Shown instead of the preview when its chunk cannot be loaded (offline, a broken deploy). */
export const PREVIEW_LOAD_ERROR =
  'Не вдалося завантажити перегляд. Закрийте вкладку і спробуйте ще раз.';

/** The tab title of a preview: stable (Ukrainian) per template, it does not follow the language rotation. */
export const previewTitleOf = (template: keyof typeof PREVIEW_TITLE_NAME): string =>
  `ПЕРЕГЛЯД: ${PREVIEW_TITLE_NAME[template]} — МедТабло`;
