// A big school at the limits: the state stays small and one pass over every group stays fast (ADR 0051).
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  EDU_LIMITS,
  groupDay,
  playerEduSchema,
  timetableOf,
  type PlayerEdu,
} from '@medtablo/shared';

const SUBJECTS = [
  'Математика',
  'Українська мова',
  'Фізика',
  'Хімія',
  'Історія України',
  'Біологія',
];

function bigSchool(): PlayerEdu {
  const groups = Array.from({ length: 150 }, (_, i) => ({ name: `${5 + (i % 7)}-${i}` }));
  const lessons = groups.flatMap((_, g) =>
    [1, 2, 3, 4, 5].flatMap((d) =>
      Array.from({ length: 8 }, (__, k) => ({
        g,
        d,
        n: k + 1,
        s: SUBJECTS[(g + d + k) % SUBJECTS.length]!,
        t: `Іваненко ${(g + k) % 40}`,
        r: String(100 + ((g * 3 + k) % 90)),
      })),
    ),
  );
  return {
    own: null,
    groups,
    bells: Array.from({ length: 8 }, (_, i) => ({
      n: i + 1,
      from: `${String(8 + i).padStart(2, '0')}:00`,
      to: `${String(8 + i).padStart(2, '0')}:45`,
    })),
    lessons,
    subs: [],
    holidays: [],
  };
}

describe('a school at the limits', () => {
  it('is a valid block and stays within the size the state cache warns about (40 KB gzip)', () => {
    const edu = bigSchool();
    expect(edu.lessons.length).toBe(6000);
    expect(edu.lessons.length).toBeLessThanOrEqual(EDU_LIMITS.lessons);
    expect(playerEduSchema.safeParse(edu).success).toBe(true);
    const gz = gzipSync(JSON.stringify(edu)).length;
    // Measured 2026-12-23: about 31 KB gzip (400 KB raw) for 150 groups and 6000 lessons.
    expect(gz).toBeLessThan(40 * 1024);
  });

  it('works out every group of the day in well under a second (one index per timetable)', () => {
    const tt = timetableOf(bigSchool());
    const ms = Date.UTC(2026, 11, 23, 8, 30);
    const t0 = performance.now();
    for (let g = 0; g < 150; g++) groupDay(tt, String(g), ms);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
