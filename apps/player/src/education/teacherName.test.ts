import { describe, expect, it } from 'vitest';
import { makeI18n } from '../i18n.js';
import { teacherField } from './teacherName.js';

const name = (code: string, base: string, tr?: Record<string, Record<string, string>>) =>
  teacherField(code, makeI18n(code).field as never, tr, base);

describe('teacherField', () => {
  it('transliterates on the English board', () => {
    expect(name('en', 'Щербина О. І.').text).toBe('Shcherbyna O. I.');
    expect(name('en', 'Згурський Юлія').text).toBe('Zghurskyi Yuliia');
    expect(name('en', 'Калиничев Є. Ь.').text).toBe('Kalynychev Ye.');
  });
  it('drops apostrophes and soft signs, keeps double initials and hyphens', () => {
    expect(name('en', "Мар'яна Лук’яненко-Ґалаґан").text).toBe('Mariana Lukianenko-Galagan');
    expect(name('en', 'Ільченко Ю.Є.').text).toBe('Ilchenko Yu.Ye.');
  });
  it('keeps Latin and mixed strings', () => {
    expect(name('en', 'John Smith').text).toBe('John Smith');
    expect(name('en', 'Smith Іван').text).toBe('Smith Ivan');
  });
  it('a manual translation wins', () => {
    expect(name('en', 'Щербина', { en: { teacher: 'Shcherbyna (Dr)' } }).text).toBe(
      'Shcherbyna (Dr)',
    );
  });
  it('uk and other languages show the original', () => {
    expect(name('uk', 'Щербина').text).toBe('Щербина');
    expect(name('de', 'Щербина').text).toBe('Щербина');
    expect(name('de', 'Щербина').lang).toBe('uk');
  });
});
