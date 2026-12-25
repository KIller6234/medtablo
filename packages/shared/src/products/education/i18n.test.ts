import { describe, expect, it } from 'vitest';
import {
  type EduBoardKey,
  EDU_BOARD_KEYS,
  EDU_BOARD_TEXT,
  EDU_HIGHER_TEXT,
  eduText,
} from './i18n.js';
import { EDU_LESSON_SCHEMA, EDU_LESSON_SCHEMA_HIGHER } from './schema.js';

const labelOf = (doc: typeof EDU_LESSON_SCHEMA, key: string) =>
  doc.fields.find((f) => f.key === key)?.label;

describe('education texts (ADR 0051, 0056)', () => {
  it('has every key in uk and en, with the same {n} placeholders and no empty text', () => {
    for (const key of EDU_BOARD_KEYS) {
      const uk = EDU_BOARD_TEXT.uk[key];
      const en = EDU_BOARD_TEXT.en[key];
      expect(uk.trim(), key).not.toBe('');
      expect(en.trim(), key).not.toBe('');
      expect(uk.includes('{n}'), key).toBe(en.includes('{n}'));
    }
  });

  it('keeps the university overrides to known keys with matching placeholders', () => {
    for (const lang of ['uk', 'en'] as const) {
      for (const [key, text] of Object.entries(EDU_HIGHER_TEXT[lang])) {
        expect(EDU_BOARD_KEYS as readonly string[], key).toContain(key);
        expect(text.includes('{n}')).toBe(EDU_BOARD_TEXT[lang][key as EduBoardKey].includes('{n}'));
      }
    }
    expect(Object.keys(EDU_HIGHER_TEXT.uk).sort()).toEqual(Object.keys(EDU_HIGHER_TEXT.en).sort());
  });

  it('calls the university teacher an Instructor on the board and in the schema', () => {
    expect(eduText('en', 'teacher', undefined, 'higher')).toBe('Instructor');
    expect(eduText('en', 'teacher')).toBe('Teacher');
    expect(labelOf(EDU_LESSON_SCHEMA_HIGHER, 'teacher')?.en).toBe('Instructor');
    expect(labelOf(EDU_LESSON_SCHEMA_HIGHER, 'teacher')?.uk).toBe('Викладач');
  });

  it('uses the words of a school or a university consistently in uk', () => {
    expect(eduText('uk', 'lesson')).toBe('урок');
    expect(eduText('uk', 'lesson', undefined, 'higher')).toBe('пара');
    expect(eduText('en', 'lesson')).toBe('lesson');
    expect(eduText('en', 'lesson', undefined, 'higher')).toBe('class');
    expect(eduText('uk', 'weekOdd')).toBe('чисельник');
    expect(eduText('uk', 'weekEven')).toBe('знаменник');
    expect(eduText('en', 'allCorps', undefined, 'higher')).toBe('All buildings');
  });

  it('falls back to Ukrainian for any other language', () => {
    for (const key of EDU_BOARD_KEYS) {
      expect(eduText('de', key, 3)).toBe(eduText('uk', key, 3));
      expect(eduText('de', key, 3, 'higher')).toBe(eduText('uk', key, 3, 'higher'));
    }
    expect(eduText('de', 'startsIn', 7)).toBe('через 7 хв');
  });
});
