import { describe, expect, it } from 'vitest';
import { parsePreview, previewTitle } from './params.js';

describe('parsePreview', () => {
  it('reads template, theme and language', () => {
    expect(parsePreview('?preview=sport&theme=green&lang=en')).toEqual({
      template: 'sport',
      theme: 'green',
      lang: 'en',
    });
  });

  it('defaults: blue theme, no fixed language', () => {
    expect(parsePreview('?preview=medical')).toEqual({
      template: 'medical',
      theme: 'blue',
      lang: null,
    });
  });

  it('an unknown theme or language falls back, never reaches the page', () => {
    expect(parsePreview('?preview=transport&theme=pink&lang=xx')).toEqual({
      template: 'transport',
      theme: 'blue',
      lang: null,
    });
  });

  it('is not a preview without a known template (the normal board starts)', () => {
    for (const q of [
      '',
      '?',
      '?client=android',
      '?preview=',
      '?preview=admin',
      '?preview=__proto__',
    ]) {
      expect(parsePreview(q)).toBeNull();
    }
  });
});

describe('previewTitle', () => {
  it('is Ukrainian and names the template, whatever language the board shows', () => {
    expect(previewTitle('sport')).toBe('ПЕРЕГЛЯД: Тренування (спорт) — МедТабло');
    expect(previewTitle('transport')).toBe('ПЕРЕГЛЯД: Відправлення (транспорт) — МедТабло');
  });
});
