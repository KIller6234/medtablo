// A schema used by the tests of the field core (not exported from the package).
import { fieldSchemaDocSchema, type FieldSchemaDoc } from './schema.js';

export const sample: FieldSchemaDoc = fieldSchemaDocSchema.parse({
  v: 1,
  fields: [
    {
      key: 'title',
      type: 'text',
      label: { uk: 'Назва', en: 'Title' },
      required: true,
      maxLength: 20,
    },
    { key: 'room', type: 'text', label: { uk: 'Кабінет', en: 'Room' }, minLength: 2 },
    {
      key: 'places',
      type: 'number',
      label: { uk: 'Місць', en: 'Seats' },
      min: 0,
      max: 500,
      decimals: 1,
    },
    { key: 'start', type: 'time', label: { uk: 'Початок', en: 'Start' } },
    { key: 'day', type: 'date', label: { uk: 'Дата', en: 'Date' } },
    {
      key: 'kind',
      type: 'select',
      label: { uk: 'Вид', en: 'Kind' },
      options: [
        { value: 'lecture', label: { uk: 'Лекція', en: 'Lecture' } },
        { value: 'lab', label: { uk: 'Лабораторна', en: 'Lab' } },
      ],
    },
    { key: 'photo', type: 'image', label: { uk: 'Фото', en: 'Photo' } },
    { key: 'site', type: 'link', label: { uk: 'Сайт', en: 'Site' } },
  ],
});
