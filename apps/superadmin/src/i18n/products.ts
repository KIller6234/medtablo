export const products = {
  title: 'Каталог продуктів',
  code: 'Код',
  name: 'Назва',
  description: 'Опис',
  statusLabel: 'Статус',
  actions: 'Дії',
  edit: 'Редагувати',
  editTitle: 'Редагувати продукт',
  retiredHint: 'Нові доступи видаються лише для продуктів, що продаються. Видані не змінюються.',
  nameRequired: 'Вкажіть назву',
  status: {
    draft: 'Чернетка',
    on_sale: 'Продається',
    retired: 'Знято з продажу',
  },
} as const;
