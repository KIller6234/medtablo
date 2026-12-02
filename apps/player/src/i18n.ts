// Interface strings of the player. Uk only until 4.1 moves them to Language.strings (uk + en).
export const uk = {
  doctor: 'Лікар',
  name: 'ПІБ',
  cabinet: 'Каб.',
  floorCol: 'Пов.',
  days: ['Пн', 'Вт', 'Ср', 'Чт', 'Пт'],
  none: 'Прийому немає',
  floor: (n: number) => `${n} поверх`,
  allFloors: 'Усі поверхи',
  page: (p: number, n: number) => `Сторінка ${p} з ${n}`,
  empty: 'Розклад поки порожній',
  loading: 'Завантаження…',
  pairTitle: 'Підключення екрана',
  pairStep: 'Введіть цей код в адмінці: розділ «Екрани» → «Підключити екран»',
  pairWait: 'Очікуємо підключення…',
  offline: 'Немає зв’язку з сервером, повторюємо спробу…',
  logoAlt: 'Логотип закладу',
} as const;
