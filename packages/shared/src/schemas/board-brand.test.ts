import { describe, expect, it } from 'vitest';
import { boardBrandStateSchema } from './board-brand.js';
import { PALETTES } from '../appearance/palettes.js';
import { THEME_IDS } from './appearance.js';
import {
  AA_RATIO,
  BG_DIM_DEFAULT,
  BG_DIM_MAX,
  BG_DIM_MIN,
  BG_TEXT_KEYS,
  boardBrandUpdateSchema,
  worstContrastOverPicture,
} from './board-brand-edit.js';

const ok = { bgColor: null, dim: 85, footerUk: '', footerEn: '' };

describe('veil over a picture', () => {
  it('every theme keeps AA text at the lowest allowed strength, over a black and a white picture', () => {
    for (const id of THEME_IDS) {
      for (const key of BG_TEXT_KEYS) {
        expect(
          worstContrastOverPicture(PALETTES[id][key], PALETTES[id].bg, BG_DIM_MIN / 100),
          `${id}.${key}`,
        ).toBeGreaterThanOrEqual(AA_RATIO);
      }
    }
  });
  it('one step weaker fails somewhere (the floor is tight, not arbitrary)', () => {
    const fails = THEME_IDS.some((id) =>
      BG_TEXT_KEYS.some(
        (k) =>
          worstContrastOverPicture(PALETTES[id][k], PALETTES[id].bg, (BG_DIM_MIN - 1) / 100) <
          AA_RATIO,
      ),
    );
    expect(fails).toBe(true);
  });
  it('without a veil text can vanish (contrast 1 on a picture of its own lightness)', () => {
    expect(worstContrastOverPicture('#808080', '#ffffff', 0)).toBe(1);
  });
  it('the default is inside the range', () => {
    expect(BG_DIM_DEFAULT).toBeGreaterThanOrEqual(BG_DIM_MIN);
    expect(BG_DIM_DEFAULT).toBeLessThanOrEqual(BG_DIM_MAX);
  });
});

describe('boardBrandUpdateSchema', () => {
  it('lower-cases the colour, trims and NFC-normalises the footer, empty footer = null', () => {
    const r = boardBrandUpdateSchema.parse({
      bgColor: '#AA00CC',
      dim: 90,
      footerUk: '  Приймальня: каб. 12 ',
      footerEn: '',
    });
    expect(r).toMatchObject({
      bgColor: '#aa00cc',
      footerUk: 'Приймальня: каб. 12',
      footerEn: null,
    });
  });
  it.each([
    { ...ok, bgColor: 'red' },
    { ...ok, bgColor: '#fff' },
    { ...ok, dim: BG_DIM_MIN - 1 },
    { ...ok, dim: BG_DIM_MAX + 1 },
    { ...ok, dim: 85.5 },
    { ...ok, footerUk: 'a'.repeat(121) },
    { ...ok, footerEn: 'a‮b' },
    { ...ok, footerUk: '<b>hi</b>' },
    { ...ok, footerUk: 'див. https://example.com' },
    { ...ok, footerEn: 'see www.example.com' },
    { ...ok, footerEn: 'javascript:alert(1)' },
    { ...ok, extra: 1 },
    { bgColor: null, dim: 85, footerUk: '' },
  ])('refuses %j', (body) => {
    expect(boardBrandUpdateSchema.safeParse(body).success).toBe(false);
  });
  it.each([
    'пишіть на a@b.ua',
    'пишіть на a＠b.ua',
    'тел. 044 123 45 67',
    'тел. 044-123-45-67',
    'тел. (044) 123.45.67',
    '０４４１２３４５６７',
    'див. clinic.com.ua',
    'див. clinic.com',
    'див. СайТ.UA',
    'http: clinic',
    'ｈｔｔｐｓ：//x',
    'ｗｗｗ．x',
    'www .x',
  ])('refuses a foreign contact in the footer (phishing): %s', (text) => {
    expect(boardBrandUpdateSchema.safeParse({ ...ok, footerUk: text }).success).toBe(false);
    expect(boardBrandUpdateSchema.safeParse({ ...ok, footerEn: text }).success).toBe(false);
  });
  it('still allows ordinary hours, a room number and a short number', () => {
    for (const t of [
      'Реєстратура: пн–пт 08:00–17:00, каб. 12',
      'Тел. 103 · 112',
      'Reception, floor 2',
    ]) {
      expect(boardBrandUpdateSchema.safeParse({ ...ok, footerUk: t }).success, t).toBe(true);
    }
  });
  it('accepts exactly 120 characters (counted after NFC)', () => {
    expect(boardBrandUpdateSchema.safeParse({ ...ok, footerUk: 'я'.repeat(120) }).success).toBe(
      true,
    );
  });
});

describe('boardBrandStateSchema', () => {
  it('accepts what the server sends', () => {
    const b = {
      bgUrl: `/api/player/logo/${'a'.repeat(64)}-${'b'.repeat(32)}`,
      dim: 85,
      footer: { uk: 'ok' },
    };
    expect(boardBrandStateSchema.parse(b)).toEqual(b);
  });
  it.each([
    { bgColor: 'url(x)' },
    { bgUrl: 'https://evil/x.png' },
    { dim: 'a' },
    { footer: { uk: 1 } },
  ])('refuses %j (the player then drops the whole block)', (bad) => {
    expect(boardBrandStateSchema.safeParse(bad).success).toBe(false);
  });
});
