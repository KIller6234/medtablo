// Data of the demo school (ADR 0051): a few classes, the bells and two weeks of a timetable (a numerator and a
// denominator lesson in a slot). Used by the seed, the screenshots and the e2e; it is not a real school.
import type { WeekKind } from './schema.js';

export const DEMO_BELLS = [
  { number: 1, startTime: '08:30', endTime: '09:15' },
  { number: 2, startTime: '09:25', endTime: '10:10' },
  { number: 3, startTime: '10:20', endTime: '11:05' },
  { number: 4, startTime: '11:25', endTime: '12:10' },
  { number: 5, startTime: '12:30', endTime: '13:15' },
  { number: 6, startTime: '13:25', endTime: '14:10' },
  { number: 7, startTime: '14:20', endTime: '15:05' },
] as const;

export const DEMO_GROUPS = ['5-А', '5-Б', '6-А', '7-А', '9-Б', '11-А'] as const;

const SUBJECTS: readonly (readonly [string, string, string])[] = [
  ['Українська мова', 'Коваленко О. М.', '12'],
  ['Математика', 'Бондаренко І. П.', '21'],
  ['Англійська мова', 'Шевченко Т. В.', '14'],
  ['Історія України', 'Мельник Н. О.', '18'],
  ['Фізика', 'Ткаченко В. С.', '31'],
  ['Біологія', 'Кравченко Л. А.', '33'],
  ['Фізична культура', 'Олійник Д. Р.', 'Спортзал'],
  ['Інформатика', 'Поліщук А. Ю.', '25'],
  ['Хімія', 'Савченко М. Г.', '32'],
  ['Географія', 'Лисенко К. В.', '16'],
];

export interface DemoLesson {
  group: string;
  weekday: number;
  lessonNumber: number;
  subject: string;
  teacher: string;
  room: string;
  week: WeekKind;
}

/** Five days, five or six lessons a day per group; every third slot has a numerator and a denominator version. */
export function demoLessons(): DemoLesson[] {
  const out: DemoLesson[] = [];
  DEMO_GROUPS.forEach((group, gi) => {
    for (let weekday = 1; weekday <= 5; weekday++) {
      const count = 5 + ((gi + weekday) % 2);
      for (let n = 1; n <= count; n++) {
        const pick = (gi * 3 + weekday * 2 + n) % SUBJECTS.length;
        const [subject, teacher, room] = SUBJECTS[pick]!;
        if (n % 3 === 0) {
          const [s2, t2, r2] = SUBJECTS[(pick + 4) % SUBJECTS.length]!;
          out.push({ group, weekday, lessonNumber: n, subject, teacher, room, week: 'odd' });
          out.push({
            group,
            weekday,
            lessonNumber: n,
            subject: s2,
            teacher: t2,
            room: r2,
            week: 'even',
          });
        } else {
          out.push({ group, weekday, lessonNumber: n, subject, teacher, room, week: 'all' });
        }
      }
    }
  });
  return out;
}
