import { describe, expect, it } from 'vitest';
import { SPORT_BOARD_KEYS, SPORT_BOARD_TEXT, sportText } from './sport/i18n';
import { CULTURE_BOARD_KEYS, CULTURE_BOARD_TEXT, cultureText } from './culture/i18n';
import { TRANSPORT_BOARD_KEYS, TRANSPORT_BOARD_TEXT, transportText } from './transport/i18n';

const sets = [
  {
    name: 'sport',
    keys: SPORT_BOARD_KEYS as readonly string[],
    text: SPORT_BOARD_TEXT as Record<'uk' | 'en', Record<string, string>>,
  },
  {
    name: 'culture',
    keys: CULTURE_BOARD_KEYS as readonly string[],
    text: CULTURE_BOARD_TEXT as Record<'uk' | 'en', Record<string, string>>,
  },
  {
    name: 'transport',
    keys: TRANSPORT_BOARD_KEYS as readonly string[],
    text: TRANSPORT_BOARD_TEXT as Record<'uk' | 'en', Record<string, string>>,
  },
];

type Texts = Record<'uk' | 'en', Record<string, string>>;
function val(text: Texts, lang: 'uk' | 'en', key: string): string {
  const v = text[lang][key];
  if (v === undefined) throw new Error(`missing ${lang}.${key}`);
  return v;
}

describe.each(sets)('board texts: $name', ({ keys, text }) => {
  it('has no duplicate keys', () => {
    expect(new Set(keys).size).toBe(keys.length);
  });
  it('uk and en have exactly the declared keys', () => {
    expect(Object.keys(text.uk).sort()).toEqual([...keys].sort());
    expect(Object.keys(text.en).sort()).toEqual([...keys].sort());
  });
  it('has no empty or padded strings', () => {
    for (const lang of ['uk', 'en'] as const)
      for (const k of keys) {
        const v = val(text, lang, k);
        expect(v, `${lang}.${k}`).toBeTruthy();
        expect(v, `${lang}.${k}`).toBe(v.trim());
      }
  });
  it('uses the same placeholders in uk and en', () => {
    for (const k of keys) {
      const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
      expect(ph(val(text, 'en', k)), k).toBe(ph(val(text, 'uk', k)));
    }
  });
  it('keeps strings short enough for the board', () => {
    for (const lang of ['uk', 'en'] as const)
      for (const k of keys) {
        const max = k.startsWith('status')
          ? 20
          : k.startsWith('col') || k.startsWith('kind')
            ? 14
            : 50;
        expect(val(text, lang, k).length, `${lang}.${k}`).toBeLessThanOrEqual(max);
      }
  });
  it('en has no Cyrillic, uk has Cyrillic', () => {
    for (const k of keys) {
      expect(val(text, 'en', k), k).not.toMatch(/[А-Яа-яІіЇїЄєҐґ]/);
      expect(val(text, 'uk', k), k).toMatch(/[А-Яа-яІіЇїЄєҐґ]/);
    }
  });
});

describe('terms are consistent between products', () => {
  it('uses the same hall/venue wording', () => {
    expect(SPORT_BOARD_TEXT.en.venue).toBe(CULTURE_BOARD_TEXT.en.venue);
    expect(SPORT_BOARD_TEXT.uk.venue).toBe(CULTURE_BOARD_TEXT.uk.venue);
    expect(SPORT_BOARD_TEXT.en.allVenues).toBe(CULTURE_BOARD_TEXT.en.allVenues);
    expect(SPORT_BOARD_TEXT.uk.noVenues).toBe(CULTURE_BOARD_TEXT.uk.noVenues);
    expect(SPORT_BOARD_TEXT.en.noVenues).toBe(CULTURE_BOARD_TEXT.en.noVenues);
  });
  it('uses the same words for shared statuses', () => {
    for (const lang of ['uk', 'en'] as const) {
      expect(SPORT_BOARD_TEXT[lang].cancelled).toBe(CULTURE_BOARD_TEXT[lang].cancelled);
      expect(SPORT_BOARD_TEXT[lang].cancelled).toBe(TRANSPORT_BOARD_TEXT[lang].statusCancelled);
      expect(SPORT_BOARD_TEXT[lang].moved).toBe(CULTURE_BOARD_TEXT[lang].moved);
      expect(SPORT_BOARD_TEXT[lang].minutesLeft).toBe(CULTURE_BOARD_TEXT[lang].minutesLeft);
      expect(SPORT_BOARD_TEXT[lang].startsIn).toBe(CULTURE_BOARD_TEXT[lang].startsIn);
      expect(SPORT_BOARD_TEXT[lang].startsIn).toBe(TRANSPORT_BOARD_TEXT[lang].in);
    }
  });
  it('keeps the departure vocabulary', () => {
    expect(TRANSPORT_BOARD_TEXT.uk.colPlatform).toBe('Платформа');
    expect(TRANSPORT_BOARD_TEXT.en.colPlatform).toBe('Platform');
    expect(TRANSPORT_BOARD_TEXT.uk.statusDelayed).toContain('Затримка');
    expect(TRANSPORT_BOARD_TEXT.uk.statusBoarding).toBe('Посадка');
    expect(TRANSPORT_BOARD_TEXT.en.statusBoarding).toBe('Boarding');
    expect(TRANSPORT_BOARD_TEXT.en.noDirection).toContain(
      TRANSPORT_BOARD_TEXT.en.colDirection.toLowerCase(),
    );
  });
  it('does not use the word "venue" in English board texts', () => {
    for (const t of [SPORT_BOARD_TEXT.en, CULTURE_BOARD_TEXT.en])
      for (const v of Object.values(t)) expect(v).not.toMatch(/venue/i);
  });
});

describe('text helpers and fallback', () => {
  it('falls back to Ukrainian for any non-en language', () => {
    expect(sportText('de', 'now')).toBe('Зараз');
    expect(cultureText('pl', 'today')).toBe('Сьогодні');
    expect(transportText('', 'schedule')).toBe('Відправлення');
  });
  it('uses English for en', () => {
    expect(sportText('en', 'now')).toBe('Now');
    expect(cultureText('en', 'today')).toBe('Today');
    expect(transportText('en', 'schedule')).toBe('Departures');
  });
  it('substitutes placeholders, also with special replacement characters', () => {
    expect(sportText('uk', 'startsIn', 5)).toBe('через 5 хв');
    expect(sportText('en', 'movedTo', 'Hall $& 2')).toBe('to "Hall $& 2"');
    expect(cultureText('en', 'inHall', "A $' B")).toBe('hall "A $\' B"');
    expect(transportText('en', 'statusDelayed', 7)).toBe('Delayed +7 min');
  });
  it('returns the template untouched without an argument', () => {
    expect(sportText('en', 'minutesLeft')).toBe('{n} min left');
  });
});
