import { describe, expect, it } from 'vitest';
import { doctorCreateSchema } from './doctor.js';
import { floorCreateSchema } from './floor.js';
import { organizationProfileSchema } from './appearance.js';
import { screenNameSchema } from './screen.js';
import { UNSAFE_TEXT_RE } from './text.js';

const doctor = { floorId: 'f1', spec: 'Хірург', name: 'Іваненко Іван Іванович' };

describe('unsafe text', () => {
  it.each([
    ['private use', 'аб'],
    ['private use plane', 'а\u{F0000}б'],
    ['unassigned', 'а͸б'],
    ['noncharacter', 'а￿б'],
  ])('rejects %s everywhere', (_n, bad) => {
    expect(UNSAFE_TEXT_RE.test(bad)).toBe(true);
    expect(doctorCreateSchema.safeParse({ ...doctor, name: bad }).success).toBe(false);
    expect(organizationProfileSchema.safeParse({ name: bad, subtitle: '' }).success).toBe(false);
    expect(screenNameSchema.safeParse(bad).success).toBe(false);
    expect(floorCreateSchema.safeParse({ number: 1, name: bad, shelter: '' }).success).toBe(false);
    expect(floorCreateSchema.safeParse({ number: 1, name: 'x', shelter: bad }).success).toBe(false);
  });

  it('keeps ordinary Ukrainian and emoji-free text', () => {
    expect(screenNameSchema.parse('Реєстратура №1 — вхід')).toBe('Реєстратура №1 — вхід');
  });
});

describe('NFC normalisation', () => {
  const decomposed = 'Йосип Їванов'; // "й" and "ї"-like with combining marks
  const composed = decomposed.normalize('NFC');

  it('stores the composed form in every text schema', () => {
    expect(decomposed).not.toBe(composed);
    expect(doctorCreateSchema.parse({ ...doctor, name: decomposed }).name).toBe(composed);
    expect(organizationProfileSchema.parse({ name: decomposed, subtitle: decomposed })).toEqual({
      name: composed,
      subtitle: composed,
    });
    expect(screenNameSchema.parse(decomposed)).toBe(composed);
    expect(
      floorCreateSchema.parse({ number: 1, name: decomposed, shelter: decomposed }),
    ).toMatchObject({
      name: composed,
      shelter: composed,
    });
  });

  it('counts the length after normalisation', () => {
    const name = 'й'.repeat(120); // 120 decomposed "й" = 240 code units, 120 composed
    expect(organizationProfileSchema.safeParse({ name, subtitle: '' }).success).toBe(true);
  });
});
