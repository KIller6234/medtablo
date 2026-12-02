// Builds the .xlsx used by the MVP scenario with the same library as the admin export.
import writeExcelFile from 'write-excel-file/node';

export interface FixtureDoctor {
  spec: string;
  name: string;
  cabinet: string;
  floor: number;
  hours: [string, string, string, string, string];
}

const A = '08:00–14:00';
const B = '14:00–18:00';

// Names are unique per floor so a leak between screens is visible by name.
export const FIXTURE_DOCTORS: FixtureDoctor[] = [
  {
    spec: 'Терапевт',
    name: 'Іваненко Марія Петрівна',
    cabinet: '101',
    floor: 1,
    hours: [A, A, A, A, A],
  },
  {
    spec: 'Хірург',
    name: 'Коваль Андрій Олегович',
    cabinet: '102',
    floor: 1,
    hours: [B, B, B, B, B],
  },
  {
    spec: 'Окуліст',
    name: 'Мельник Оксана Іванівна',
    cabinet: '103',
    floor: 1,
    hours: [A, '', A, '', A],
  },
  {
    spec: 'Кардіолог',
    name: 'Шевчук Дмитро Сергійович',
    cabinet: '201',
    floor: 2,
    hours: [A, A, B, B, A],
  },
  {
    spec: 'Невролог',
    name: 'Бондаренко Ірина Василівна',
    cabinet: '202',
    floor: 2,
    hours: [B, A, B, A, B],
  },
  {
    spec: 'Педіатр',
    name: 'Ткаченко Олена Миколаївна',
    cabinet: '301',
    floor: 3,
    hours: [A, A, A, A, A],
  },
];

const HEADER = ['Лікар', 'ПІБ', '№ каб.', 'Поверх', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Примітка'];

export async function buildScheduleXlsx(doctors = FIXTURE_DOCTORS): Promise<Buffer> {
  const cell = (value: string) => (value === '' ? null : { value, type: String });
  const rows = [
    HEADER.map((h) => ({ value: h, type: String, fontWeight: 'bold' as const })),
    ...doctors.map((d) => [d.spec, d.name, d.cabinet, String(d.floor), ...d.hours, ''].map(cell)),
  ];
  return writeExcelFile(rows, { sheet: 'Розклад' }).toBuffer();
}
