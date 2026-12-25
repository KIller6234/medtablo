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

// ---- The demo university (ADR 0056): two corpuses, bells of an academic hour, pairs of two bells ---------------

/** Bells of an academic hour (45 min); a pair takes two of them: 1+2, 3+4, 5+6, 7+8. */
export const DEMO_HIGHER_BELLS = [
  { number: 1, startTime: '08:30', endTime: '09:15' },
  { number: 2, startTime: '09:20', endTime: '10:05' },
  { number: 3, startTime: '10:25', endTime: '11:10' },
  { number: 4, startTime: '11:15', endTime: '12:00' },
  { number: 5, startTime: '12:20', endTime: '13:05' },
  { number: 6, startTime: '13:10', endTime: '13:55' },
  { number: 7, startTime: '14:15', endTime: '15:00' },
  { number: 8, startTime: '15:05', endTime: '15:50' },
] as const;

/** Corpus 0 is the first branch, corpus 1 the second one ("Корпус 2"). */
export const DEMO_HIGHER_CORPS = ['Головний корпус', 'Корпус 2'] as const;
export const DEMO_HIGHER_GROUPS = [
  { name: 'КН-11', corp: 0 },
  { name: 'КН-21', corp: 0 },
  { name: 'ПМ-31', corp: 0 },
  { name: 'ФІ-12', corp: 1 },
  { name: 'ЕК-22', corp: 1 },
] as const;

const COURSES: readonly (readonly [string, string, string])[] = [
  ['Вища математика', 'проф. Мельник О. І.', 'А-101'],
  ['Програмування', 'доц. Бондар І. П.', 'Б-204'],
  ['Дискретна математика', 'доц. Ткаченко В. С.', 'А-215'],
  ['Англійська мова', 'ст. викл. Шевченко Т. В.', 'В-12'],
  ['Фізика', 'проф. Кравченко Л. А.', 'Ф-305'],
  ['Історія України', 'доц. Лисенко К. В.', 'А-001'],
  ['Бази даних', 'доц. Поліщук А. Ю.', 'Б-110'],
  ['Мікроекономіка', 'проф. Савченко М. Г.', 'Е-21'],
];

export interface DemoHigherLesson extends DemoLesson {
  span: number;
}

/** Monday to Friday: two or three pairs a day per group; a pair of a numerator week and one of a denominator week share a slot now and then. */
export function demoHigherLessons(): DemoHigherLesson[] {
  const out: DemoHigherLesson[] = [];
  DEMO_HIGHER_GROUPS.forEach((g, gi) => {
    for (let weekday = 1; weekday <= 5; weekday++) {
      const pairs = 2 + ((gi + weekday) % 2);
      for (let p = 0; p < pairs; p++) {
        const lessonNumber = 1 + p * 2 + ((gi + weekday) % 3 === 0 ? 2 : 0);
        if (lessonNumber + 1 > 8) continue;
        const [subject, teacher, room] = COURSES[(gi * 3 + weekday * 2 + p) % COURSES.length]!;
        const split = (weekday + p) % 4 === 0;
        if (split) {
          const [s2, t2, r2] = COURSES[(gi * 3 + weekday * 2 + p + 3) % COURSES.length]!;
          out.push({
            group: g.name,
            weekday,
            lessonNumber,
            span: 2,
            subject,
            teacher,
            room,
            week: 'odd',
          });
          out.push({
            group: g.name,
            weekday,
            lessonNumber,
            span: 2,
            subject: s2,
            teacher: t2,
            room: r2,
            week: 'even',
          });
        } else {
          out.push({
            group: g.name,
            weekday,
            lessonNumber,
            span: 2,
            subject,
            teacher,
            room,
            week: 'all',
          });
        }
      }
    }
  });
  return out;
}
