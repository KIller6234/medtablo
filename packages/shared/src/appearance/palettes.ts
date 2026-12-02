import { THEME_IDS, type ThemeId } from '../schemas/appearance.js';

/** Every colour the board uses; the player turns it into CSS variables, the admin into a preview. */
export interface Palette {
  /** Admin label. */
  name: string;
  head: string;
  /** Text on `head`. */
  headText: string;
  bg: string;
  rowA: string;
  rowB: string;
  text: string;
  th: string;
  today: string;
  todayHead: string;
  todayHeadText: string;
  mute: string;
  /** Cross in the default logo: it sits on a white disc, so it must differ from `head` on black. */
  cross: string;
}

export const PALETTES: Readonly<Record<ThemeId, Palette>> = {
  blue: {
    name: 'Синя',
    head: '#0b4f8a',
    headText: '#ffffff',
    bg: '#f4f7fb',
    rowA: '#ffffff',
    rowB: '#e8f0fa',
    text: '#10243a',
    th: '#d5e3f3',
    today: '#fff1c2',
    todayHead: '#ffd666',
    todayHeadText: '#10243a',
    mute: '#3d4d5e',
    cross: '#0b4f8a',
  },
  green: {
    name: 'Зелена',
    head: '#0f6b4f',
    headText: '#ffffff',
    bg: '#f3f8f5',
    rowA: '#ffffff',
    rowB: '#e5f3ec',
    text: '#0f2a20',
    th: '#cfe8dc',
    today: '#fff1c2',
    todayHead: '#ffd666',
    todayHeadText: '#0f2a20',
    mute: '#3b5247',
    cross: '#0f6b4f',
  },
  contrast: {
    name: 'Контрастна',
    head: '#000000',
    headText: '#ffffff',
    bg: '#0d1117',
    rowA: '#161b22',
    rowB: '#222a35',
    text: '#ffffff',
    th: '#2d3643',
    today: '#4d3e00',
    todayHead: '#ffcc00',
    todayHeadText: '#000000',
    mute: '#dde3e9',
    cross: '#b42318',
  },
};

export const paletteOf = (id: ThemeId): Palette => PALETTES[id];

/** CSS custom properties of a palette (the single place that names them). */
export function paletteVars(p: Palette): Record<string, string> {
  return {
    '--head': p.head,
    '--head-text': p.headText,
    '--bg': p.bg,
    '--row-a': p.rowA,
    '--row-b': p.rowB,
    '--text': p.text,
    '--th': p.th,
    '--today': p.today,
    '--today-head': p.todayHead,
    '--today-head-text': p.todayHeadText,
    '--mute': p.mute,
    '--cross': p.cross,
  };
}

export const THEME_LIST: readonly ThemeId[] = THEME_IDS;
