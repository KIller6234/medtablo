import { describe, expect, it } from 'vitest';
import { dayBit, daysText, parseDays, runsOnWeekday } from './days.js';

describe('weekday mask', () => {
  it('Monday is 1 and Sunday 64', () => {
    expect(dayBit(1)).toBe(1);
    expect(dayBit(7)).toBe(64);
    expect(runsOnWeekday(31, 5)).toBe(true);
    expect(runsOnWeekday(31, 6)).toBe(false);
  });

  it('writes the days of a mask, a run of three or more as a range', () => {
    expect(daysText(127, 'uk')).toBe('Щодня');
    expect(daysText(127, 'en')).toBe('Daily');
    expect(daysText(31, 'uk')).toBe('Пн–Пт');
    expect(daysText(96, 'uk')).toBe('Сб, Нд');
    expect(daysText(1 | 4 | 16, 'uk')).toBe('Пн, Ср, Пт');
    expect(daysText(1 | 2 | 4 | 64, 'en')).toBe('Mon–Wed, Sun');
    expect(daysText(0, 'uk')).toBe('');
  });
});

describe('parseDays', () => {
  it.each([
    ['Пн-Пт', 31],
    ['пн - пт', 31],
    ['Пн–Пт', 31],
    ['Сб,Нд', 96],
    ['Сб, Нд', 96],
    ['1-5', 31],
    ['1,3,5', 1 | 4 | 16],
    ['12345', 31],
    ['щодня', 127],
    ['Щодня', 127],
    ['every day', 127],
    ['будні', 31],
    ['вихідні', 96],
    ['Mon-Fri', 31],
    ['Mon, Wed', 1 | 4],
    ['понеділок, середа', 1 | 4],
    ["П'ятниця", 16],
    ['Пт-Пн', 16 | 32 | 64 | 1],
    ['Fri-Mon', 16 | 32 | 64 | 1],
    ['Нд', 64],
  ])('reads %s', (text, mask) => {
    expect(parseDays(text)).toBe(mask);
  });

  it.each(['', '   ', 'будь-коли', 'Пн-Пт-Нд', '8', '0', 'Mon,Foo', 'x'.repeat(81)])(
    'refuses %j',
    (text) => {
      expect(parseDays(text)).toBeNull();
    },
  );

  it('round trips every mask through the text of both languages', () => {
    for (let m = 1; m <= 127; m++) {
      expect(parseDays(daysText(m, 'uk'))).toBe(m);
      expect(parseDays(daysText(m, 'en'))).toBe(m);
    }
  });
});
