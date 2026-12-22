// @vitest-environment jsdom
import { PALETTES, type BoardBrandState, type PlayerState } from '@medtablo/shared';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import { I18nProvider, i18nOf } from '../i18n.js';
import type { PlayerSession, SessionSnapshot } from '../session/session.js';
import { BoardBackdrop, BoardFooter } from './Brand.js';
import { brandVars, footerOf } from './brand.js';

const URL = `/api/player/logo/${'a'.repeat(64)}-${'b'.repeat(32)}`;

describe('brandVars / footerOf (pure)', () => {
  it('a colour sets the stage background and black or white text for what lies on it', () => {
    expect(brandVars({ bgColor: '#fab507' })).toEqual({
      '--bg': '#fab507',
      '--bg-text': '#000000',
    });
    expect(brandVars({ bgColor: '#3b0764' })).toMatchObject({ '--bg-text': '#ffffff' });
  });
  it('a picture, nothing or a malformed colour set no variable', () => {
    expect(brandVars({ bgUrl: URL, dim: 85 })).toBeUndefined();
    expect(brandVars(undefined)).toBeUndefined();
    expect(brandVars({})).toBeUndefined();
  });
  it('footer: English where written, otherwise Ukrainian (marked as such inside another language)', () => {
    const b: BoardBrandState = { footer: { uk: 'Реєстратура', en: 'Reception' } };
    expect(footerOf(b, 'uk')).toEqual({ text: 'Реєстратура', attrs: {} });
    expect(footerOf(b, 'en')).toEqual({ text: 'Reception', attrs: {} });
    expect(footerOf(b, 'de')).toEqual({ text: 'Реєстратура', attrs: { lang: 'uk' } });
    expect(footerOf({ footer: { uk: 'Тільки' } }, 'en')).toEqual({
      text: 'Тільки',
      attrs: { lang: 'uk' },
    });
    expect(footerOf({}, 'uk')).toBeNull();
    expect(footerOf({ footer: { uk: '' } }, 'uk')).toBeNull();
  });
});

const empty: PlayerState = {
  serverTime: '2026-01-07T10:00:00.000Z',
  organization: { name: 'К', subtitle: '', logoUrl: null },
  floor: null,
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
};
const inLang = (code: string, ui: React.ReactNode) => (
  <I18nProvider value={{ ...i18nOf(empty, 'uk'), code }}>{ui}</I18nProvider>
);

describe('BoardFooter', () => {
  afterEach(cleanup);
  it('shows plain text only: markup in the text stays text, there is no link', () => {
    const { container } = render(
      inLang(
        'uk',
        <BoardFooter board={{ footer: { uk: '<a href="x">z</a><script>1</script>' } }} />,
      ),
    );
    const f = container.querySelector('footer.bfoot')!;
    expect(f.textContent).toBe('<a href="x">z</a><script>1</script>');
    expect(f.querySelector('a, script')).toBeNull();
  });
  it('switches with the language and marks the Ukrainian fallback', () => {
    const board = { footer: { uk: 'Реєстратура', en: 'Reception' } };
    const en = render(inLang('en', <BoardFooter board={board} />));
    expect(en.container.textContent).toBe('Reception');
    en.unmount();
    const de = render(inLang('de', <BoardFooter board={board} />));
    expect(de.container.textContent).toBe('Реєстратура');
    expect(de.container.querySelector('footer')!.getAttribute('lang')).toBe('uk');
  });
  it('draws nothing without a footer', () => {
    expect(render(inLang('uk', <BoardFooter board={undefined} />)).container.innerHTML).toBe('');
  });
});

describe('BoardBackdrop (lazy, never breaks the board)', () => {
  const made: { src: string; onload: (() => void) | null; onerror: (() => void) | null }[] = [];
  beforeEach(() => {
    made.length = 0;
    vi.stubGlobal(
      'Image',
      class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        private _src = '';
        constructor() {
          made.push(this as never);
        }
        set src(v: string) {
          this._src = v;
        }
        get src() {
          return this._src;
        }
      },
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('draws nothing until the picture has loaded, then the picture under the veil', () => {
    const { container } = render(<BoardBackdrop url={URL} dim={85} />);
    expect(made[0]!.src).toBe(URL);
    expect(container.innerHTML).toBe('');
    act(() => made[0]!.onload?.());
    const layer = container.querySelector<HTMLElement>('.bgl')!;
    expect(layer.style.getPropertyValue('--dim')).toBe('0.85');
    expect(layer.style.backgroundImage).toContain(URL);
    expect(layer.getAttribute('aria-hidden')).toBe('true');
  });

  it('a picture that fails to load (offline, 404) leaves the plain theme and throws nothing', () => {
    const { container } = render(<BoardBackdrop url={URL} dim={85} />);
    act(() => made[0]!.onerror?.());
    expect(container.innerHTML).toBe('');
  });

  it('a late answer for an old address is ignored', () => {
    const other = `/api/player/logo/${'c'.repeat(64)}-${'d'.repeat(32)}`;
    const { container, rerender } = render(<BoardBackdrop url={URL} dim={85} />);
    rerender(<BoardBackdrop url={other} dim={85} />);
    act(() => made[0]!.onload?.());
    expect(container.innerHTML).toBe('');
    act(() => made[1]!.onload?.());
    expect(container.querySelector<HTMLElement>('.bgl')!.style.backgroundImage).toContain(other);
  });
});

describe('the app: an alert (and the closed screen) always win over the brand', () => {
  afterEach(cleanup);
  const session = (s: PlayerState): PlayerSession => ({
    start: vi.fn(),
    stop: vi.fn(),
    subscribe(l) {
      l({
        phase: 'board',
        code: null,
        state: s,
        offline: false,
        source: 'network',
      } as SessionSnapshot);
      return () => undefined;
    },
  });
  const branded: PlayerState = {
    ...empty,
    organization: {
      ...empty.organization,
      board: { bgColor: '#112233', footer: { uk: 'Реєстратура' } },
    },
  };
  const alertOf = (level: 'red' | 'yellow' | 'none') => ({
    level,
    since: '2026-01-07T09:00:00.000Z',
    source: 'api' as const,
    data: true,
    oblast: 10,
    map: null,
    clearedAt: null,
    siren: false,
    sirenSeconds: 30,
    showMap: true,
  });

  it('a calm board shows the colour and the footer', () => {
    const { container } = render(<App session={session({ ...branded, alert: alertOf('none') })} />);
    const stage = container.querySelector<HTMLElement>('.stage')!;
    expect(stage.style.getPropertyValue('--bg')).toBe('#112233');
    expect(container.querySelector('.bfoot')?.textContent).toBe('Реєстратура');
  });

  it.each(['red', 'yellow'] as const)(
    'a %s alert: no footer, no brand colour, no picture layer',
    (level) => {
      const { container } = render(
        <App session={session({ ...branded, alert: alertOf(level) })} />,
      );
      expect(container.querySelector('[data-alert]')).toBeTruthy();
      expect(container.querySelector('.bfoot')).toBeNull();
      expect(container.querySelector('.bgl')).toBeNull();
      const stage = container.querySelector<HTMLElement>('.stage')!;
      expect(stage.style.getPropertyValue('--bg')).toBe(PALETTES.blue.bg);
    },
  );

  it('a closed client shows neither', () => {
    const { container } = render(<App session={session({ ...branded, closed: true })} />);
    expect(container.querySelector('.bfoot')).toBeNull();
    expect(container.querySelector<HTMLElement>('.stage')!.style.getPropertyValue('--bg')).toBe(
      PALETTES.blue.bg,
    );
  });
});
